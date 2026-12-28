<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { ElMessage } from 'element-plus';
import type { TaskDto } from '@wintask/shared';
import { getErrorMessage } from '../api/client';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import ErrorBar from '../components/ErrorBar.vue';
import TaskEditDialog from '../components/TaskEditDialog.vue';
import TaskRow from '../components/TaskRow.vue';
import WidgetMenu from '../components/WidgetMenu.vue';
import { useTauriEvent, type TasksChangedPayload } from '../composables/useTasksChanged';
import { useWidgetStore } from '../stores/widgetStore';
import type { DesktopState, Settings } from '../types';

const store = useWidgetStore();

const settings = ref<Settings>({
  locked: false,
  topmost: false,
  autoStart: false,
});
const desktopState = ref<DesktopState | null>(null);

const dialogVisible = ref(false);
const editingTask = ref<TaskDto | null>(null);
const confirmVisible = ref(false);
const deletingTask = ref<TaskDto | null>(null);

useTauriEvent<TasksChangedPayload>('tasks-changed', (payload) => {
  void store.handleTasksChanged(payload?.source);
});
useTauriEvent('widget-shown', () => {
  void store.handleWidgetShown();
});

async function loadSettings(): Promise<void> {
  try {
    settings.value = await invoke<Settings>('get_settings');
  } catch (err) {
    console.warn('读取设置失败', err);
  }
  try {
    desktopState.value = await invoke<DesktopState>('get_desktop_state');
  } catch (err) {
    console.warn('读取桌面状态失败', err);
  }
}

function reportActionError(err: unknown): void {
  console.error(err);
  store.setError(getErrorMessage(err));
}

async function openManager(): Promise<void> {
  try {
    await invoke('show_manager');
  } catch (err) {
    reportActionError(err);
  }
}

async function toggleLock(): Promise<void> {
  try {
    settings.value = await invoke<Settings>('set_locked', {
      locked: !settings.value.locked,
    });
  } catch (err) {
    reportActionError(err);
  }
}

async function toggleTopmost(): Promise<void> {
  try {
    const state = await invoke<DesktopState>('set_topmost', {
      topmost: !settings.value.topmost,
    });
    desktopState.value = state;
    settings.value = { ...settings.value, topmost: state.desiredTopmost };
  } catch (err) {
    reportActionError(err);
  }
}

async function toggleAutostart(): Promise<void> {
  try {
    settings.value = await invoke<Settings>('set_autostart', {
      enabled: !settings.value.autoStart,
    });
  } catch (err) {
    reportActionError(err);
  }
}

async function exitApp(): Promise<void> {
  try {
    await invoke('exit_app');
  } catch (err) {
    reportActionError(err);
  }
}

function submitQuickAdd(): void {
  void store.quickAdd();
}

function openCreate(): void {
  editingTask.value = null;
  dialogVisible.value = true;
}

function openEdit(task: TaskDto): void {
  editingTask.value = task;
  dialogVisible.value = true;
}

function onSaved(_kind: 'create' | 'edit'): void {
  void store.afterEdited();
}

function onEditNotFound(): void {
  ElMessage.warning('任务不存在或已被删除');
  dialogVisible.value = false;
  void store.load();
}

function askRemove(task: TaskDto): void {
  deletingTask.value = task;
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

// 轮询刷新：OpenCode 插件桥接写入任务时前端没有本地操作触发的跨窗口事件，定时拉取保持实时。
let pollTimer: ReturnType<typeof setInterval> | undefined;

onMounted(() => {
  void store.init();
  void loadSettings();
  pollTimer = setInterval(() => {
    if (store.initialized && !store.errorMessage && !store.isLoading && !store.isAdding) {
      void store.load();
    }
  }, 2000);
});

onUnmounted(() => {
  if (pollTimer) {
    clearInterval(pollTimer);
  }
  store.abortPending();
});
</script>

<template>
  <main class="widget-shell">
    <header class="widget-header">
      <span class="dot" />
      <span class="title">我的任务</span>
      <span class="count-badge">未完成 {{ store.unfinishedCount }}</span>
      <div
        class="widget-drag-area"
        :data-tauri-drag-region="settings.locked ? undefined : ''"
        aria-hidden="true"
      />
      <WidgetMenu
        :settings="settings"
        :desktop-state="desktopState"
        @new-task="openCreate"
        @open-manager="openManager"
        @refresh="store.retry()"
        @toggle-lock="toggleLock"
        @toggle-topmost="toggleTopmost"
        @toggle-autostart="toggleAutostart"
        @exit="exitApp"
      />
    </header>

    <div class="quick-add">
      <el-input
        v-model="store.quickAddText"
        class="quick-add-input"
        placeholder="添加任务，按回车保存…"
        :disabled="store.isAdding"
        aria-label="快速添加任务"
        @keyup.enter="submitQuickAdd"
      >
        <template #prefix>
          <span class="quick-add-plus">＋</span>
        </template>
      </el-input>
    </div>

    <ErrorBar
      v-if="store.errorMessage && !store.isLoading"
      class="widget-error"
      :message="store.errorMessage"
      show-retry
      closable
      @retry="store.retry()"
      @close="store.clearError()"
    />

    <section class="widget-list" aria-label="未完成任务">
      <div v-if="store.isLoading && store.tasks.length === 0" class="widget-state">
        {{ store.initialized ? '加载中…' : '正在启动任务服务…' }}
      </div>
      <div v-else-if="store.tasks.length === 0" class="widget-state">没有未完成任务</div>
      <TaskRow
        v-for="task in store.tasks"
        :key="task.id"
        :task="task"
        :busy="store.busyIds.has(task.id)"
        @toggle="store.toggleDone(task)"
        @edit="openEdit(task)"
        @remove="askRemove(task)"
      />
    </section>

    <button v-if="store.hasMore" type="button" class="has-more" @click="openManager">
      还有 {{ store.total - store.tasks.length }} 条未完成，打开完整窗口查看 ›
    </button>

    <footer class="widget-footer">
      <button type="button" class="footer-btn" @click="store.retry()">
        <span class="footer-icon">↻</span> 刷新
      </button>
      <button type="button" class="footer-btn footer-btn--primary" @click="openManager">
        打开完整窗口 ›
      </button>
    </footer>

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
  </main>
</template>

<style scoped>
.widget-shell {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100vw;
  height: 100vh;
  padding: 10px 12px 8px;
  overflow: hidden;
  border-radius: var(--radius-widget);
  background: #ffffff;
  color: var(--color-text);
  font-family: var(--font-family-base);
  font-size: 13px;
  box-shadow: 0 4px 18px rgb(15 23 42 / 14%);
}

.widget-header {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  flex-shrink: 0;
  user-select: none;
}

.dot {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--color-primary);
}

.title {
  color: var(--color-text);
  font-size: 15px;
  font-weight: 600;
  white-space: nowrap;
}

.count-badge {
  padding: 1px 6px;
  border-radius: 10px;
  background: var(--color-bg-muted);
  color: var(--color-text-secondary);
  font-size: 11px;
  white-space: nowrap;
}

.widget-drag-area {
  flex: 1;
  align-self: stretch;
  min-width: 12px;
}

.quick-add {
  flex-shrink: 0;
}

.quick-add-plus {
  color: var(--color-text-secondary);
  font-size: 13px;
}

.quick-add :deep(.el-input__wrapper) {
  min-height: 32px;
  border-radius: var(--radius-control);
  box-shadow: 0 0 0 1px var(--color-border) inset;
}

.quick-add :deep(.el-input__wrapper.is-focus) {
  box-shadow: 0 0 0 1px var(--color-primary) inset;
}

.widget-error {
  flex-shrink: 0;
}

.widget-list {
  flex: 1;
  min-height: 0;
  margin: 0 -2px;
  padding: 0 2px;
  overflow-y: auto;
  border-top: 1px solid #f1f5f9;
}

.widget-state {
  padding: 28px 8px;
  color: var(--color-text-secondary);
  font-size: 12px;
  text-align: center;
}

.has-more {
  flex-shrink: 0;
  padding: 3px 2px;
  border: none;
  background: transparent;
  color: var(--color-text-secondary);
  font: inherit;
  font-size: 11px;
  text-align: left;
  cursor: pointer;
}

.has-more:hover {
  color: var(--color-primary);
}

.widget-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  height: 26px;
  padding-top: 4px;
  border-top: 1px solid var(--color-border);
}

.footer-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 4px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--color-text-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.footer-btn:hover {
  background: var(--color-bg-muted);
  color: var(--color-text);
}

.footer-btn--primary {
  color: var(--color-primary);
}

.footer-btn--primary:hover {
  background: #eff6ff;
  color: var(--color-primary-hover);
}

.footer-icon {
  font-size: 13px;
  line-height: 1;
}
</style>
