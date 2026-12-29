<script setup lang="ts">
import { ref, watch } from 'vue';
import type { TaskDto, TaskRunDto } from '@wintask/shared';
import { getErrorMessage, isAbortError } from '../api/client';
import { getTaskRuns } from '../api/tasks';

const props = defineProps<{
  modelValue: boolean;
  task: TaskDto | null;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: boolean];
}>();

const runs = ref<TaskRunDto[]>([]);
const loading = ref(false);
const errorMessage = ref<string | null>(null);
let requestSeq = 0;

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

async function loadRuns(): Promise<void> {
  const task = props.task;
  if (!task) {
    return;
  }
  const seq = ++requestSeq;
  loading.value = true;
  errorMessage.value = null;
  try {
    const response = await getTaskRuns(task.id);
    if (seq !== requestSeq) {
      return;
    }
    runs.value = response.items;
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

watch(
  () => [props.modelValue, props.task?.id, props.task?.updatedAt] as const,
  ([visible, taskId, updatedAt], previous) => {
    if (!visible || taskId === undefined) {
      requestSeq += 1;
      return;
    }
    const previousVisible = previous?.[0] ?? false;
    const previousTaskId = previous?.[1];
    if (!previousVisible || previousTaskId !== taskId) {
      runs.value = [];
    }
    void updatedAt;
    void loadRuns();
  },
);
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="task ? `执行记录 - ${task.title}` : '执行记录'"
    width="560px"
    class="runs-dialog"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div v-if="task?.description" class="runs-summary">
      <div class="runs-summary-title">任务总结</div>
      <div class="runs-summary-text">{{ task.description }}</div>
    </div>
    <div v-if="loading" class="runs-state">加载中…</div>
    <div v-else-if="errorMessage" class="runs-state runs-state--error">{{ errorMessage }}</div>
    <div v-else-if="runs.length === 0" class="runs-state">暂无执行记录</div>
    <ul v-else class="runs-list">
      <li v-for="run in runs" :key="run.id" class="run-item">
        <div class="run-head">
          <el-tag size="small" :type="statusTypes[run.status]">{{ statusLabels[run.status] }}</el-tag>
          <span class="run-time">{{ formatTime(run.startedAt) }}</span>
          <span class="run-duration">{{ formatDuration(run) }}</span>
        </div>
        <div v-if="run.summary" class="run-summary">{{ run.summary }}</div>
        <div v-if="run.sessionId" class="run-meta">会话：{{ run.sessionId }}</div>
      </li>
    </ul>
  </el-dialog>
</template>

<style scoped>
.runs-summary {
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: #f8fafc;
}

.runs-summary-title {
  margin-bottom: 4px;
  color: var(--color-text-secondary);
  font-size: 11px;
  font-weight: 600;
}

.runs-summary-text {
  color: var(--color-text);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}

.runs-state {
  padding: 24px 0;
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
  gap: 10px;
  max-height: 380px;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}

.run-item {
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-bg);
}

.run-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.run-time {
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.run-duration {
  margin-left: auto;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.run-summary {
  margin-top: 6px;
  color: var(--color-text);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
}

.run-meta {
  margin-top: 4px;
  color: var(--color-text-secondary);
  font-size: 11px;
  word-break: break-all;
}
</style>
