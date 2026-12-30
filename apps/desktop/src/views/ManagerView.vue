<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import type { InputInstance } from 'element-plus';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { TaskDto } from '@wintask/shared';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import ErrorBar from '../components/ErrorBar.vue';
import PriorityDot from '../components/PriorityDot.vue';
import StatusTag from '../components/StatusTag.vue';
import TaskEditDialog from '../components/TaskEditDialog.vue';
import TaskRecordDialog from '../components/TaskRecordDialog.vue';
import { useTauriEvent, type TasksChangedPayload } from '../composables/useTasksChanged';
import { useManagerStore } from '../stores/managerStore';
import { formatDueDate, isDueSoon, isOverdue } from '../utils/date';

const store = useManagerStore();
const searchInputRef = useTemplateRef<InputInstance>('searchInputRef');
const selectedTaskId = ref<number | null>(null);

const dialogVisible = ref(false);
const editingTask = ref<TaskDto | null>(null);
const confirmVisible = ref(false);
const deletingTask = ref<TaskDto | null>(null);
const runsDialogVisible = ref(false);
const runsTask = ref<TaskDto | null>(null);
// 记录弹窗跟随列表轮询更新（总结写入后立即显示新标题与描述）。
const runsTaskCurrent = computed(() => {
  const selected = runsTask.value;
  if (!selected) {
    return null;
  }
  return store.tasks.find((task) => task.id === selected.id) ?? selected;
});

const selectedTask = computed(
  () => store.tasks.find((task) => task.id === selectedTaskId.value) ?? null,
);

// 批量删除模式：默认不显示选择列，只有点击「批量删除」进入模式后才出现勾选项。
const batchMode = ref(false);
// 批量删除选择：自己维护选中编号集合，避免表格轮询替换数据时丢失选择。
const selectedIds = ref<Set<number>>(new Set());
const batchDeleting = ref(false);
const selectedCount = computed(() => selectedIds.value.size);
const allSelected = computed(
  () => store.tasks.length > 0 && store.tasks.every((task) => selectedIds.value.has(task.id)),
);
const someSelected = computed(() => selectedIds.value.size > 0 && !allSelected.value);

function clearSelection(): void {
  if (selectedIds.value.size > 0) {
    selectedIds.value = new Set();
  }
}

function toggleSelect(row: unknown): void {
  const id = (row as TaskDto).id;
  const next = new Set(selectedIds.value);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  selectedIds.value = next;
}

function toggleSelectAll(): void {
  if (allSelected.value) {
    clearSelection();
  } else {
    selectedIds.value = new Set(store.tasks.map((task) => task.id));
  }
}

/** 进入批量删除模式：显示选择列并清空上次选择。 */
function enterBatchMode(): void {
  if (batchDeleting.value) {
    return;
  }
  clearSelection();
  batchMode.value = true;
}

/** 退出批量删除模式：隐藏选择列并清空选择。 */
function exitBatchMode(): void {
  if (batchDeleting.value) {
    return;
  }
  clearSelection();
  batchMode.value = false;
}

// 筛选/搜索/分页变化时清空选择，避免误删不在当前视图的任务。
watch(
  () => [store.statusFilter, store.projectFilter, store.appliedSearch, store.page].join('|'),
  () => clearSelection(),
);

// 轮询刷新或别处删除后，只保留仍在当前列表中的选择。
watch(
  () => store.tasks,
  (tasks) => {
    if (selectedIds.value.size === 0) {
      return;
    }
    const ids = new Set(tasks.map((task) => task.id));
    const kept = [...selectedIds.value].filter((id) => ids.has(id));
    if (kept.length !== selectedIds.value.size) {
      selectedIds.value = new Set(kept);
    }
  },
);

/** 批量删除选中的任务：确认后逐条删除；全部成功后退出批量模式，失败的任务保留选中方便重试。 */
async function batchDelete(): Promise<void> {
  const ids = [...selectedIds.value];
  if (!batchMode.value || ids.length === 0 || batchDeleting.value) {
    return;
  }
  try {
    await ElMessageBox.confirm(
      `确定删除选中的 ${ids.length} 个任务？删除后无法恢复。`,
      '批量删除',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
      },
    );
  } catch {
    return;
  }
  batchDeleting.value = true;
  try {
    const result = await store.batchRemoveTasks(ids);
    if (result.failedIds.length > 0) {
      // 部分失败：留在批量模式并只保留失败项选中，方便重试。
      selectedIds.value = new Set(result.failedIds);
      ElMessage.warning(`已删除 ${result.deleted} 个任务，${result.failedIds.length} 个删除失败`);
    } else {
      selectedIds.value = new Set();
      batchMode.value = false;
      ElMessage.success(`已删除 ${result.deleted} 个任务`);
    }
  } finally {
    batchDeleting.value = false;
  }
}

function onProjectFilterChange(value: unknown): void {
  if (typeof value === 'string') {
    void store.setProjectFilter(value);
  }
}

// 已完成任务行使用浅灰绿底色 + 绿色完成标记，不使用删除线。
function rowClassName({ row }: { row: TaskDto }): string {
  return row.status === 'Done' ? 'task-row--done' : '';
}
const hasFilters = computed(
  () => store.statusFilter !== 'all' || store.appliedSearch.length > 0,
);
const emptyText = computed(() =>
  hasFilters.value ? '没有符合条件的任务' : '还没有任务，点击右上角「新建任务」开始',
);

useTauriEvent('manager-shown', () => {
  void store.handleManagerShown();
});
useTauriEvent('manager-hidden', () => {
  store.handleManagerHidden();
});
useTauriEvent<TasksChangedPayload>('tasks-changed', (payload) => {
  void store.handleTasksChanged(payload?.source);
});

function openCreate(): void {
  editingTask.value = null;
  dialogVisible.value = true;
}

function openEdit(row: unknown): void {
  editingTask.value = row as TaskDto;
  dialogVisible.value = true;
}

function onSaved(kind: 'create' | 'edit'): void {
  if (kind === 'create') {
    void store.afterCreated();
  } else {
    void store.afterEdited();
  }
}

function onEditNotFound(): void {
  ElMessage.warning('任务不存在或已被删除');
  dialogVisible.value = false;
  void store.load();
}

function askRemove(row: unknown): void {
  deletingTask.value = row as TaskDto;
  confirmVisible.value = true;
}

function confirmRemove(): void {
  const task = deletingTask.value;
  confirmVisible.value = false;
  deletingTask.value = null;
  if (task) {
    void store.removeTask(task.id);
  }
}

function onRowClick(row: unknown): void {
  selectedTaskId.value = (row as TaskDto).id;
}

function openRuns(row: unknown): void {
  runsTask.value = row as TaskDto;
  runsDialogVisible.value = true;
}

function onRecordChanged(): void {
  void store.refresh();
}

function onToggle(row: unknown): void {
  void store.toggleDone(row as TaskDto);
}

function onFilterChange(value: unknown): void {
  if (value === 'all' || value === 'Todo' || value === 'InProgress' || value === 'Done') {
    void store.setStatusFilter(value);
  }
}

function onPageChange(nextPage: number): void {
  void store.goPage(nextPage);
}

function onSearchEnter(): void {
  void store.applySearch();
}

function dueDateClass(row: unknown): string {
  const task = row as TaskDto;
  if (isOverdue(task)) {
    return 'due-text--overdue';
  }
  if (isDueSoon(task)) {
    return 'due-text--soon';
  }
  return '';
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable ||
    Boolean(target.closest('[contenteditable="true"]'))
  );
}

function onKeydown(event: KeyboardEvent): void {
  const key = event.key.toLowerCase();
  if (event.ctrlKey && key === 'n') {
    event.preventDefault();
    openCreate();
    return;
  }
  if (event.ctrlKey && key === 'f') {
    event.preventDefault();
    searchInputRef.value?.focus();
    return;
  }
  if (event.key === 'F5') {
    event.preventDefault();
    void store.refresh();
    return;
  }
  if (event.key === 'Delete') {
    if (dialogVisible.value || confirmVisible.value) {
      return;
    }
    if (isEditableTarget(event.target)) {
      return;
    }
    if (selectedTask.value) {
      event.preventDefault();
      askRemove(selectedTask.value);
    }
  }
}

// 轮询刷新：OpenCode 桥接写入不会触发前端本地跨窗口事件，按固定间隔同步（仅窗口可见时）。
let pollTimer: ReturnType<typeof setInterval> | undefined;

onMounted(() => {
  window.addEventListener('keydown', onKeydown);
  pollTimer = setInterval(() => {
    if (store.isShown && !store.isLoading && !store.errorMessage) {
      void store.refresh();
    }
  }, 3000);
});

onUnmounted(() => {
  if (pollTimer) {
    clearInterval(pollTimer);
  }
  window.removeEventListener('keydown', onKeydown);
  store.abortPending();
});
</script>

<template>
  <main class="manager-shell">
    <div class="manager-container">
      <header class="manager-header">
        <div>
          <h1 class="manager-title">任务管理</h1>
          <p class="manager-subtitle">高效管理任务，专注重要事项。</p>
        </div>
        <el-button type="primary" class="new-task-btn" @click="openCreate">
          ＋ 新建任务
        </el-button>
      </header>

      <section class="manager-toolbar" aria-label="筛选与搜索">
        <el-select
          class="filter-select"
          :model-value="store.statusFilter"
          aria-label="状态筛选"
          @change="onFilterChange"
        >
          <el-option label="全部状态" value="all" />
          <el-option label="待办" value="Todo" />
          <el-option label="进行中" value="InProgress" />
          <el-option label="已完成" value="Done" />
        </el-select>

        <el-select
          class="project-select"
          :model-value="store.projectFilter"
          aria-label="项目筛选"
          @change="onProjectFilterChange"
        >
          <el-option label="全部项目" value="all" />
          <el-option
            v-for="project in store.projects"
            :key="project"
            :label="project"
            :value="project"
          />
          <el-option label="无项目（手动任务）" value="none" />
        </el-select>

        <el-input
          ref="searchInputRef"
          v-model="store.searchInput"
          class="search-input"
          placeholder="搜索标题或描述…"
          clearable
          aria-label="搜索任务"
          @keyup.enter="onSearchEnter"
        />

        <div class="toolbar-actions">
          <template v-if="batchMode">
            <el-button
              class="batch-cancel-btn"
              :disabled="batchDeleting"
              @click="exitBatchMode"
            >
              取消
            </el-button>
            <el-button
              type="danger"
              class="batch-confirm-btn"
              :loading="batchDeleting"
              :disabled="selectedCount === 0 || batchDeleting"
              @click="batchDelete"
            >
              删除选中{{ selectedCount > 0 ? `（${selectedCount}）` : '' }}
            </el-button>
          </template>
          <el-button
            v-else
            type="danger"
            plain
            class="batch-delete-btn"
            @click="enterBatchMode"
          >
            批量删除
          </el-button>
          <el-button class="refresh-btn" @click="store.refresh()">↻ 刷新</el-button>
        </div>
      </section>

      <ErrorBar
        v-if="store.errorMessage"
        :message="store.errorMessage"
        show-retry
        closable
        @retry="store.retry()"
        @close="store.clearError()"
      />

      <section class="manager-card">
        <div class="table-wrap">
          <el-table
            v-loading="store.isLoading"
            :data="store.tasks"
            row-key="id"
            height="100%"
            class="task-table"
            highlight-current-row
            :row-class-name="rowClassName"
            @row-click="onRowClick"
            @row-dblclick="openEdit"
          >
            <el-table-column
              v-if="batchMode"
              width="50"
              align="center"
              class-name="batch-select-cell"
            >
              <template #header>
                <el-checkbox
                  :model-value="allSelected"
                  :indeterminate="someSelected"
                  :disabled="store.tasks.length === 0"
                  aria-label="全选当前页任务"
                  title="全选当前页"
                  @change="toggleSelectAll"
                />
              </template>
              <template #default="{ row }">
                <div class="select-cell" @click.stop>
                  <el-checkbox
                    :model-value="selectedIds.has(row.id)"
                    :aria-label="`选择任务：${row.title}`"
                    @change="toggleSelect(row)"
                  />
                </div>
              </template>
            </el-table-column>

            <el-table-column width="60" label="完成" align="center">
              <template #default="{ row }">
                <div class="check-cell" @click.stop>
                  <el-checkbox
                    :model-value="row.status === 'Done'"
                    :aria-label="`切换完成状态：${row.title}`"
                    @change="onToggle(row)"
                  />
                </div>
              </template>
            </el-table-column>

            <el-table-column prop="title" label="标题" min-width="280">
              <template #default="{ row }">
                <span
                  class="task-title"
                  :class="{ 'task-title--done': row.status === 'Done' }"
                  :title="row.title"
                >
                  <span
                    v-if="row.status === 'Done'"
                    class="task-done-mark"
                    aria-hidden="true"
                  >
                    ✓
                  </span>
                  <span class="task-title-text">{{ row.title }}</span>
                </span>
                <div v-if="row.source === 'opencode' || row.activeDetail" class="task-sub-line">
                  <span v-if="row.source === 'opencode'" class="source-badge">OpenCode</span>
                  <span v-if="row.activeDetail" class="active-detail">{{ row.activeDetail }}</span>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="状态" width="120">
              <template #default="{ row }">
                <StatusTag :status="row.status" />
              </template>
            </el-table-column>

            <el-table-column label="优先级" width="100">
              <template #default="{ row }">
                <PriorityDot :priority="row.priority" show-label />
              </template>
            </el-table-column>

            <el-table-column label="起始日期" width="110">
              <template #default="{ row }">
                <span v-if="row.startDate" class="due-text">
                  {{ formatDueDate(row.startDate) }}
                </span>
                <span v-else class="due-empty">—</span>
              </template>
            </el-table-column>

            <el-table-column label="预计截止日期" width="130">
              <template #default="{ row }">
                <span v-if="row.dueDate" class="due-text" :class="dueDateClass(row)">
                  {{ formatDueDate(row.dueDate) }}
                </span>
                <span v-else class="due-empty">—</span>
              </template>
            </el-table-column>

            <el-table-column label="实际完成日期" width="120">
              <template #default="{ row }">
                <span v-if="row.completedDate" class="completed-date">
                  {{ formatDueDate(row.completedDate) }}
                </span>
                <span v-else class="due-empty">—</span>
              </template>
            </el-table-column>

            <el-table-column label="操作" width="190" align="right">
              <template #default="{ row }">
                <el-button link type="primary" class="row-action" @click.stop="openRuns(row)">
                  记录
                </el-button>
                <el-button link type="primary" class="row-action" @click.stop="openEdit(row)">
                  编辑
                </el-button>
                <el-button
                  link
                  type="danger"
                  class="row-action"
                  @click.stop="askRemove(row)"
                >
                  删除
                </el-button>
              </template>
            </el-table-column>

            <template #empty>
              <div class="empty-state">{{ emptyText }}</div>
            </template>
          </el-table>
        </div>

        <footer class="manager-footer">
          <span class="total-text">共 {{ store.total }} 条</span>
          <el-pagination
            background
            layout="prev, pager, next"
            :page-size="store.pageSize"
            :total="store.total"
            :current-page="store.page"
            @current-change="onPageChange"
          />
        </footer>
      </section>
    </div>

    <TaskEditDialog
      v-model="dialogVisible"
      :task="editingTask"
      @saved="onSaved"
      @not-found="onEditNotFound"
    />
    <ConfirmDialog
      v-model="confirmVisible"
      :task-title="deletingTask?.title ?? ''"
      @confirm="confirmRemove"
    />
    <TaskRecordDialog
      v-model="runsDialogVisible"
      :task="runsTaskCurrent"
      @changed="onRecordChanged"
    />
  </main>
</template>

<style scoped>
.manager-shell {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  padding: 18px 24px 20px;
  overflow: hidden;
  background: linear-gradient(180deg, #f4f7ff 0%, #f8fafc 100%);
  color: var(--color-text);
  font-family: var(--font-family-base);
  font-size: 13px;
}

.manager-container {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 14px;
  width: 100%;
  max-width: 1280px;
  min-height: 0;
  margin: 0 auto;
}

.manager-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-shrink: 0;
}

.manager-title {
  margin: 0;
  color: #111827;
  font-size: 22px;
  font-weight: 700;
  line-height: 1.3;
}

.manager-subtitle {
  margin: 4px 0 0;
  color: var(--color-text-secondary);
  font-size: 12px;
}

.new-task-btn {
  height: 36px;
  padding: 0 18px;
  font-weight: 600;
}

.manager-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.filter-select {
  width: 140px;
}

.project-select {
  width: 170px;
}

.search-input {
  width: 300px;
  max-width: 42vw;
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.manager-card {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: var(--color-bg);
  box-shadow: 0 6px 20px rgb(15 23 42 / 5%);
}

.table-wrap {
  flex: 1;
  min-height: 0;
}

.task-table {
  --el-table-border-color: #eef2f7;
  --el-table-header-bg-color: #f8fafc;
  --el-table-header-text-color: #64748b;
  --el-table-row-hover-bg-color: #f8fafc;
  font-size: 13px;
}

.task-title {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
  color: var(--color-text);
  font-size: 13px;
}

.task-title-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 已完成任务：不使用删除线，标题保持正常深色，由绿色 ✓ 与浅灰绿行底标识。 */
.task-title--done {
  color: var(--color-text);
}

.task-done-mark {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: #dcfce7;
  color: #15803d;
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
}

.select-cell {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

:deep(.el-table__body tr.task-row--done > td.el-table__cell) {
  background: #f3faf5;
}

:deep(.el-table__body tr.task-row--done:hover > td.el-table__cell) {
  background: #eaf7ee;
}

:deep(.el-table__body tr.task-row--done.current-row > td.el-table__cell) {
  background: #e6f5ea;
}

.task-sub-line {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  margin-top: 2px;
  color: var(--color-text-secondary);
  font-size: 11px;
  line-height: 1.3;
  white-space: nowrap;
}

.source-badge {
  flex-shrink: 0;
  padding: 0 4px;
  border-radius: 4px;
  background: #eef2ff;
  color: #4338ca;
  font-size: 10px;
}

.active-detail {
  overflow: hidden;
  text-overflow: ellipsis;
}

.check-cell {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.due-text {
  color: var(--color-text);
  font-variant-numeric: tabular-nums;
}

.due-text--overdue {
  color: var(--color-danger);
  font-weight: 500;
}

.due-text--soon {
  color: var(--color-warning);
  font-weight: 500;
}

.due-empty {
  color: #94a3b8;
}

.completed-date {
  color: #15803d;
  font-variant-numeric: tabular-nums;
}

.row-action {
  padding: 2px 4px;
}

.empty-state {
  padding: 36px 0;
  color: var(--color-text-secondary);
  font-size: 13px;
}

.manager-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  padding: 10px 16px;
  border-top: 1px solid #eef2f7;
  background: var(--color-bg);
}

.total-text {
  color: var(--color-text-secondary);
  font-size: 12px;
}

:deep(.el-table th.el-table__cell) {
  font-weight: 600;
}

:deep(.el-table .cell) {
  line-height: 1.4;
}

:deep(.el-table__row) {
  height: 46px;
}

:deep(.el-table__empty-block) {
  min-height: 220px;
}
</style>
