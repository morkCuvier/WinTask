<script setup lang="ts">
import { computed, onUnmounted, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { TaskDto, TaskRunDto, TaskWorklogDto, TaskWorklogSource } from '@wintask/shared';
import { getErrorMessage, isAbortError } from '../api/client';
import {
  createTaskWorklog,
  deleteTaskWorklog,
  getTask,
  getTaskRuns,
  getTaskWorklogs,
  requestTaskSummary,
  splitTaskWorklog,
  updateTaskWorklog,
} from '../api/tasks';
import { formatDueDate } from '../utils/date';
import PriorityDot from './PriorityDot.vue';
import StatusTag from './StatusTag.vue';

const props = defineProps<{
  modelValue: boolean;
  task: TaskDto | null;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: boolean];
  changed: [];
}>();

const worklogs = ref<TaskWorklogDto[]>([]);
const runs = ref<TaskRunDto[]>([]);
const loading = ref(false);
const errorMessage = ref<string | null>(null);
const logExpanded = ref(false);
let requestSeq = 0;

const sourceLabels: Record<TaskWorklogSource, string> = {
  'opencode-summary': '模型总结',
  manual: '手动',
  mcp: 'MCP',
  'opencode-tool': 'OpenCode',
};

const statusLabels: Record<TaskRunDto['status'], string> = {
  running: '执行中',
  succeeded: '成功',
  failed: '失败',
  interrupted: '已中断',
};

const statusTypes: Record<TaskRunDto['status'], 'primary' | 'success' | 'danger' | 'info'> = {
  running: 'primary',
  succeeded: 'success',
  failed: 'danger',
  interrupted: 'info',
};

// 只提示最近一次失败/中断；成功流水收在执行日志里，不作为工作记录展示。
const failureNotice = computed(() => {
  const latest = runs.value[0];
  return latest && (latest.status === 'failed' || latest.status === 'interrupted')
    ? latest
    : null;
});

function formatTime(iso: string | null): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString('zh-CN', { hour12: false });
}

function oneLineDescription(text: string): string {
  return text.replace(/\n/g, ' ｜ ');
}

function formatDuration(run: TaskRunDto): string {
  if (!run.endedAt) {
    return '进行中';
  }
  const ms = new Date(run.endedAt).getTime() - new Date(run.startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) {
    return '—';
  }
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

async function loadAll(): Promise<void> {
  const task = props.task;
  if (!task) {
    return;
  }
  const seq = ++requestSeq;
  loading.value = true;
  errorMessage.value = null;
  try {
    const [worklogResponse, runResponse] = await Promise.all([
      getTaskWorklogs(task.id),
      getTaskRuns(task.id),
    ]);
    if (seq !== requestSeq) {
      return;
    }
    worklogs.value = worklogResponse.items;
    runs.value = runResponse.items;
  } catch (err) {
    if (seq !== requestSeq || isAbortError(err)) {
      return;
    }
    errorMessage.value = getErrorMessage(err);
  } finally {
    if (seq === requestSeq) {
      loading.value = false;
    }
  }
}

const requestingSummary = ref(false);
let summaryPollTimer: ReturnType<typeof setInterval> | undefined;

function stopSummaryPolling(): void {
  if (summaryPollTimer) {
    clearInterval(summaryPollTimer);
    summaryPollTimer = undefined;
  }
  requestingSummary.value = false;
}

watch(
  () => [props.modelValue, props.task?.id, props.task?.updatedAt] as const,
  ([visible, taskId], previous) => {
    if (!visible || taskId === undefined) {
      requestSeq += 1;
      stopSummaryPolling();
      return;
    }
    const wasVisible = previous?.[0] ?? false;
    const previousTaskId = previous?.[1];
    if (!wasVisible || previousTaskId !== taskId) {
      worklogs.value = [];
      runs.value = [];
      logExpanded.value = false;
      stopSummaryPolling();
    }
    void loadAll();
  },
);

onUnmounted(() => {
  stopSummaryPolling();
});

/**
 * 请求 OpenCode 对当前任务所属会话做整会话总结，并轮询等待完成：
 * 总结可能只完善内容、跳过重复项（不新增记录），因此同时检查工作内容数量与任务 updatedAt 变化。
 */
async function requestSummary(): Promise<void> {
  const task = props.task;
  if (!task || requestingSummary.value) {
    return;
  }
  if (task.source !== 'opencode') {
    ElMessage.warning('仅 OpenCode 任务支持生成会话总结');
    return;
  }
  const beforeCount = worklogs.value.length;
  const beforeUpdatedAt = task.updatedAt;
  requestingSummary.value = true;
  try {
    await requestTaskSummary(task.id);
    ElMessage.info('已请求 OpenCode 总结整个会话，请稍候…');
    let attempts = 0;
    let polling = false;
    if (summaryPollTimer) {
      clearInterval(summaryPollTimer);
    }
    summaryPollTimer = setInterval(async () => {
      if (polling) {
        return;
      }
      polling = true;
      attempts += 1;
      try {
        const [latestTask] = await Promise.all([getTask(task.id), loadAll()]);
        if (latestTask.updatedAt !== beforeUpdatedAt || worklogs.value.length !== beforeCount) {
          stopSummaryPolling();
          ElMessage.success('会话总结已完成');
          emit('changed');
        } else if (attempts >= 30) {
          stopSummaryPolling();
          ElMessage.warning('总结请求已发送，但暂未收到结果，请稍后刷新');
        }
      } catch (err) {
        stopSummaryPolling();
        if (!isAbortError(err)) {
          ElMessage.error(getErrorMessage(err));
        }
      } finally {
        polling = false;
      }
    }, 2000);
  } catch (err) {
    stopSummaryPolling();
    if (!isAbortError(err)) {
      ElMessage.error(getErrorMessage(err));
    }
  }
}

const editorVisible = ref(false);
const editingWorklog = ref<TaskWorklogDto | null>(null);
const saving = ref(false);
const formError = ref<string | null>(null);
const form = reactive({
  title: '',
  achieved: '',
  how: '',
  filesText: '',
});

function openCreateWorklog(): void {
  editingWorklog.value = null;
  form.title = '';
  form.achieved = '';
  form.how = '';
  form.filesText = '';
  formError.value = null;
  editorVisible.value = true;
}

function openEditWorklog(worklog: TaskWorklogDto): void {
  editingWorklog.value = worklog;
  form.title = worklog.title;
  form.achieved = worklog.achieved;
  form.how = worklog.how;
  form.filesText = worklog.files.join('\n');
  formError.value = null;
  editorVisible.value = true;
}

function parseFiles(text: string): string[] {
  const seen = new Set<string>();
  const files: string[] = [];
  for (const part of text.split(/[\n,，;；]+/)) {
    const value = part.trim().slice(0, 300);
    if (value && !seen.has(value)) {
      seen.add(value);
      files.push(value);
    }
  }
  return files.slice(0, 30);
}

async function saveWorklog(): Promise<void> {
  const task = props.task;
  if (!task) {
    return;
  }
  const title = form.title.trim();
  const achieved = form.achieved.trim();
  const how = form.how.trim();
  if (!title) {
    formError.value = '请填写成果标题';
    return;
  }
  if (!achieved) {
    formError.value = '请填写实现了什么';
    return;
  }
  saving.value = true;
  formError.value = null;
  try {
    const files = parseFiles(form.filesText);
    if (editingWorklog.value) {
      await updateTaskWorklog(task.id, editingWorklog.value.id, { title, achieved, how, files });
      ElMessage.success('工作内容已更新');
    } else {
      await createTaskWorklog(task.id, { title, achieved, how, files });
      ElMessage.success('工作内容已新增');
    }
    editorVisible.value = false;
    emit('changed');
    await loadAll();
  } catch (err) {
    if (!isAbortError(err)) {
      formError.value = getErrorMessage(err);
    }
  } finally {
    saving.value = false;
  }
}

/** 把一条工作内容记录拆分为独立新任务（新任务继承来源/会话关联并同步两边描述）。 */
async function splitWorklog(worklog: TaskWorklogDto): Promise<void> {
  const task = props.task;
  if (!task) {
    return;
  }
  try {
    await ElMessageBox.confirm(`将工作内容记录「${worklog.title}」拆分为新任务？`, '拆分任务', {
      type: 'warning',
      confirmButtonText: '拆分',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  try {
    const created = await splitTaskWorklog(task.id, worklog.id);
    ElMessage.success(`已拆分为新任务 #${created.id}`);
    emit('changed');
    await loadAll();
  } catch (err) {
    if (!isAbortError(err)) {
      ElMessage.error(getErrorMessage(err));
    }
  }
}

async function removeWorklog(worklog: TaskWorklogDto): Promise<void> {
  const task = props.task;
  if (!task) {
    return;
  }
  try {
    await ElMessageBox.confirm(`删除工作内容记录「${worklog.title}」？`, '确认删除', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  try {
    await deleteTaskWorklog(task.id, worklog.id);
    ElMessage.success('已删除工作内容记录');
    emit('changed');
    await loadAll();
  } catch (err) {
    if (!isAbortError(err)) {
      ElMessage.error(getErrorMessage(err));
    }
  }
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="task ? `任务记录 - ${task.title}` : '任务记录'"
    width="680px"
    class="record-dialog"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div v-if="task" class="record-task">
      <div class="record-task-head">
        <StatusTag :status="task.status" />
        <span v-if="task.source === 'opencode'" class="record-source">OpenCode</span>
        <PriorityDot :priority="task.priority" show-label />
        <span v-if="task.startDate" class="record-due">起始 {{ formatDueDate(task.startDate) }}</span>
        <span v-if="task.dueDate" class="record-due">
          预计截止 {{ formatDueDate(task.dueDate) }}
        </span>
        <span v-if="task.completedDate" class="record-due">
          实际完成 {{ formatDueDate(task.completedDate) }}
        </span>
      </div>
      <div v-if="task.description" class="record-current" :title="task.description">
        最新工作内容：{{ oneLineDescription(task.description) }}
      </div>
    </div>

    <div v-if="failureNotice" class="record-failure">
      最近一次执行{{ statusLabels[failureNotice.status] }}：{{
        failureNotice.summary || '请展开执行日志查看详情'
      }}
      <button type="button" class="link-btn" @click="logExpanded = true">查看执行日志</button>
    </div>

    <div class="record-section-head">
      <span class="record-section-title">工作内容记录</span>
      <div class="record-section-actions">
        <el-button
          v-if="task?.source === 'opencode'"
          size="small"
          class="request-summary-btn"
          :loading="requestingSummary"
          :disabled="requestingSummary || loading"
          @click="requestSummary"
        >
          {{ requestingSummary ? '正在生成总结…' : '生成会话总结' }}
        </el-button>
        <el-button type="primary" size="small" class="add-worklog-btn" @click="openCreateWorklog">
          ＋ 新增记录
        </el-button>
      </div>
    </div>

    <div v-if="loading && worklogs.length === 0" class="runs-state">加载中…</div>
    <div v-else-if="errorMessage" class="runs-state runs-state--error">{{ errorMessage }}</div>
    <div v-else-if="worklogs.length === 0" class="runs-state">
      暂无工作内容记录；可在 OpenCode 执行 /wintask-summary、点击“生成会话总结”或“新增记录”填写。
    </div>
    <ul v-else class="worklog-list">
      <li v-for="worklog in worklogs" :key="worklog.id" class="worklog-item">
        <div class="worklog-head">
          <span class="worklog-title">{{ worklog.title }}</span>
          <el-tag size="small" effect="plain">{{ sourceLabels[worklog.source] }}</el-tag>
          <span class="worklog-time">{{ formatTime(worklog.createdAt) }}</span>
          <span class="worklog-actions">
            <el-button
              link
              type="primary"
              size="small"
              class="split-worklog-btn"
              @click="splitWorklog(worklog)"
            >
              拆分为新任务
            </el-button>
            <el-button link type="primary" size="small" @click="openEditWorklog(worklog)">
              编辑
            </el-button>
            <el-button link type="danger" size="small" @click="removeWorklog(worklog)">
              删除
            </el-button>
          </span>
        </div>
        <div class="worklog-field"><span class="field-label">实现：</span>{{ worklog.achieved }}</div>
        <div v-if="worklog.how" class="worklog-field">
          <span class="field-label">方式：</span>{{ worklog.how }}
        </div>
        <div v-if="worklog.files.length" class="worklog-foot">
          涉及文件：
          <span v-for="file in worklog.files" :key="file" class="file-chip">{{ file }}</span>
        </div>
        <div v-if="worklog.tools.length" class="worklog-foot">
          使用工具：{{ worklog.tools.join('、') }}
        </div>
      </li>
    </ul>

    <div class="exec-log">
      <button
        type="button"
        class="exec-toggle"
        :aria-expanded="logExpanded"
        @click="logExpanded = !logExpanded"
      >
        {{ logExpanded ? '收起' : '展开' }}执行日志（排错用，共 {{ runs.length }} 条）
      </button>
      <ul v-if="logExpanded" class="runs-list">
        <li v-if="runs.length === 0" class="runs-state">暂无执行日志</li>
        <li v-for="run in runs" :key="run.id" class="run-item">
          <div class="run-head">
            <el-tag size="small" :type="statusTypes[run.status]">
              {{ statusLabels[run.status] }}
            </el-tag>
            <span class="run-time">{{ formatTime(run.startedAt) }}</span>
            <span class="run-duration">{{ formatDuration(run) }}</span>
          </div>
          <div v-if="run.summary" class="run-summary">{{ run.summary }}</div>
          <div v-if="run.sessionId" class="run-meta">会话：{{ run.sessionId }}</div>
        </li>
      </ul>
    </div>

    <el-dialog
      v-model="editorVisible"
      :title="editingWorklog ? '编辑工作内容' : '新增工作内容'"
      width="520px"
      append-to-body
      class="worklog-editor"
    >
      <div class="worklog-form">
        <div class="form-row">
          <label class="form-label" for="worklog-title">成果标题</label>
          <el-input
            id="worklog-title"
            v-model="form.title"
            maxlength="200"
            placeholder="一句话说明完成了什么"
          />
        </div>
        <div class="form-row">
          <label class="form-label" for="worklog-achieved">实现了什么</label>
          <el-input
            id="worklog-achieved"
            v-model="form.achieved"
            type="textarea"
            :rows="3"
            maxlength="2000"
            placeholder="描述工作成果与实现内容"
          />
        </div>
        <div class="form-row">
          <label class="form-label" for="worklog-how">如何实现</label>
          <el-input
            id="worklog-how"
            v-model="form.how"
            type="textarea"
            :rows="3"
            maxlength="2000"
            placeholder="关键步骤、方案或改动说明（可选）"
          />
        </div>
        <div class="form-row">
          <label class="form-label" for="worklog-files">涉及文件</label>
          <el-input
            id="worklog-files"
            v-model="form.filesText"
            type="textarea"
            :rows="2"
            placeholder="每行一个文件路径（可选）"
          />
        </div>
        <div v-if="formError" class="form-error">{{ formError }}</div>
      </div>
      <template #footer>
        <el-button @click="editorVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" class="save-worklog-btn" @click="saveWorklog">
          保存
        </el-button>
      </template>
    </el-dialog>
  </el-dialog>
</template>

<style scoped>
.record-task {
  margin-bottom: 10px;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: #f8fafc;
}

.record-task-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.record-source {
  padding: 0 5px;
  border-radius: 4px;
  background: #eef2ff;
  color: #4338ca;
  font-size: 11px;
}

.record-due {
  color: var(--color-text-secondary);
  font-size: 12px;
}

.record-current {
  margin-top: 6px;
  overflow: hidden;
  color: var(--color-text-secondary);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.record-failure {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
  padding: 8px 10px;
  border: 1px solid #fecaca;
  border-radius: 6px;
  background: #fef2f2;
  color: #b91c1c;
  font-size: 12px;
}

.link-btn {
  flex-shrink: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-primary);
  font: inherit;
  cursor: pointer;
}

.record-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 10px 0 8px;
}

.record-section-title {
  color: var(--color-text);
  font-size: 13px;
  font-weight: 600;
}

.record-section-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.worklog-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 360px;
  margin: 0;
  padding: 0 2px 0 0;
  overflow-y: auto;
  list-style: none;
}

.worklog-item {
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-bg);
}

.worklog-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.worklog-title {
  overflow: hidden;
  color: var(--color-text);
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.worklog-time {
  flex-shrink: 0;
  color: var(--color-text-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.worklog-actions {
  display: inline-flex;
  flex-shrink: 0;
  gap: 2px;
  margin-left: auto;
}

.worklog-field {
  margin-top: 6px;
  color: var(--color-text);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}

.field-label {
  color: var(--color-text-secondary);
}

.worklog-foot {
  margin-top: 6px;
  color: var(--color-text-secondary);
  font-size: 11px;
  line-height: 1.5;
  word-break: break-all;
}

.file-chip {
  display: inline-block;
  margin: 0 4px 2px 0;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--color-bg-muted);
  color: var(--color-text);
  font-size: 11px;
}

.exec-log {
  margin-top: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--color-border);
}

.exec-toggle {
  padding: 2px 0;
  border: none;
  background: transparent;
  color: var(--color-text-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.exec-toggle:hover {
  color: var(--color-primary);
}

.runs-state {
  padding: 18px 0;
  color: var(--color-text-secondary);
  font-size: 13px;
  text-align: center;
}

.runs-state--error {
  color: var(--color-danger);
}

.runs-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 240px;
  margin: 8px 0 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}

.run-item {
  padding: 6px 8px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: #f8fafc;
}

.run-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.run-time,
.run-duration {
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.run-duration {
  margin-left: auto;
}

.run-summary {
  margin-top: 4px;
  color: var(--color-text);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
}

.run-meta {
  margin-top: 3px;
  color: var(--color-text-secondary);
  font-size: 11px;
  word-break: break-all;
}

.worklog-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.form-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.form-label {
  color: var(--color-text-secondary);
  font-size: 12px;
}

.form-error {
  color: var(--color-danger);
  font-size: 12px;
}
</style>
