<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import type {
  CreateTaskRequest,
  TaskDto,
  TaskPriority,
  TaskStatus,
  UpdateTaskRequest,
} from '@wintask/shared';
import { ApiError, getErrorMessage, isAbortError } from '../api/client';
import { createTask, updateTask } from '../api/tasks';
import { isValidDateString, todayLocal } from '../utils/date';

const visible = defineModel<boolean>({ required: true });
const props = defineProps<{
  task: TaskDto | null;
}>();

const emit = defineEmits<{
  saved: [kind: 'create' | 'edit'];
  notFound: [];
}>();

interface TaskForm {
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  startDate: string;
  dueDate: string;
}

const form = reactive<TaskForm>({
  title: '',
  description: '',
  status: 'Todo',
  priority: 'Medium',
  startDate: todayLocal(),
  dueDate: '',
});

const fieldErrors = ref<Record<string, string[]>>({});
const formError = ref<string | null>(null);
const isSaving = ref(false);

const isEdit = computed(() => props.task !== null);
const topError = computed(() => formError.value ?? fieldErrors.value._root?.[0] ?? null);
// 编辑无描述的 OpenCode 任务时提示可去「记录」生成会话总结或手动填写。
const showDescriptionHint = computed(
  () =>
    isEdit.value &&
    props.task?.source === 'opencode' &&
    !props.task?.description &&
    !form.description.trim(),
);
// 只有状态从非已完成变为已完成时才自动记录实际完成日期（已完成任务再次保存保留原日期）。
const showCompletionHint = computed(
  () => form.status === 'Done' && props.task?.status !== 'Done',
);

function resetForm(): void {
  form.title = props.task?.title ?? '';
  form.description = props.task?.description ?? '';
  form.status = props.task?.status ?? 'Todo';
  form.priority = props.task?.priority ?? 'Medium';
  form.startDate = props.task ? (props.task.startDate ?? '') : todayLocal();
  form.dueDate = props.task?.dueDate ?? '';
  fieldErrors.value = {};
  formError.value = null;
  isSaving.value = false;
}

watch(
  visible,
  (open) => {
    if (open) {
      resetForm();
    }
  },
  { immediate: true },
);

function validate(): boolean {
  const errors: Record<string, string[]> = {};
  const title = form.title.trim();
  if (!title) {
    errors.title = ['标题不能为空'];
  } else if (title.length > 200) {
    errors.title = ['标题不能超过 200 字'];
  }

  if (form.description.trim().length > 2000) {
    errors.description = ['描述不能超过 2000 字'];
  }

  const startDate = (form.startDate ?? '').trim();
  if (startDate && !isValidDateString(startDate)) {
    errors.startDate = ['起始日期不是有效的日期'];
  }

  const dueDate = (form.dueDate ?? '').trim();
  if (dueDate && !isValidDateString(dueDate)) {
    errors.dueDate = ['截止日期不是有效的日期'];
  }

  fieldErrors.value = errors;
  return Object.keys(errors).length === 0;
}

async function submit(): Promise<void> {
  if (isSaving.value || !validate()) {
    return;
  }

  isSaving.value = true;
  formError.value = null;

  const payload: CreateTaskRequest = {
    title: form.title.trim(),
    description: form.description.trim() || null,
    status: form.status,
    priority: form.priority,
    startDate: (form.startDate ?? '').trim() || null,
    dueDate: (form.dueDate ?? '').trim() || null,
  };

  try {
    if (props.task) {
      await updateTask(props.task.id, payload as UpdateTaskRequest);
    } else {
      await createTask(payload);
    }
    visible.value = false;
    emit('saved', props.task ? 'edit' : 'create');
  } catch (err) {
    if (isAbortError(err)) {
      return;
    }
    if (err instanceof ApiError && err.kind === 'http' && err.status === 400 && err.errors) {
      fieldErrors.value = err.errors;
      if (Object.keys(err.errors).length === 0) {
        formError.value = '请求参数校验失败';
      }
      return;
    }
    if (err instanceof ApiError && err.kind === 'http' && err.status === 404) {
      emit('notFound');
      return;
    }
    formError.value = getErrorMessage(err);
  } finally {
    isSaving.value = false;
  }
}

function cancel(): void {
  if (!isSaving.value) {
    visible.value = false;
  }
}

function beforeClose(done: (cancel?: boolean) => void): void {
  if (!isSaving.value) {
    done();
  }
}

function onTitleEnter(event: KeyboardEvent): void {
  if (!event.isComposing) {
    void submit();
  }
}

function onStartDateChange(value: string | number | Date | null): void {
  form.startDate = typeof value === 'string' ? value : '';
}

function onDueDateChange(value: string | number | Date | null): void {
  form.dueDate = typeof value === 'string' ? value : '';
}
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="isEdit ? '编辑任务' : '新建任务'"
    width="min(520px, calc(100vw - 24px))"
    append-to-body
    class="task-edit-dialog"
    :close-on-click-modal="false"
    :close-on-press-escape="!isSaving"
    :before-close="beforeClose"
  >
    <form class="task-form" novalidate @submit.prevent="submit">
      <div v-if="topError" class="dialog-error" role="alert">{{ topError }}</div>

      <el-form label-position="top" @submit.prevent>
        <el-form-item label="标题" :error="fieldErrors.title?.[0]">
          <el-input
            v-model="form.title"
            maxlength="200"
            show-word-limit
            placeholder="请输入任务标题"
            :disabled="isSaving"
            @keyup.enter="onTitleEnter"
          />
        </el-form-item>

        <el-form-item label="描述" :error="fieldErrors.description?.[0]">
          <el-input
            v-model="form.description"
            type="textarea"
            :rows="4"
            maxlength="2000"
            show-word-limit
            resize="none"
            placeholder="请输入任务描述（可选）"
            :disabled="isSaving"
            @keydown.ctrl.enter.prevent="submit"
          />
          <div v-if="showDescriptionHint" class="description-hint">
            暂无工作内容：可在「记录」中点击“生成会话总结”，或在这里手动填写描述。
          </div>
        </el-form-item>

        <div class="form-row">
          <el-form-item label="状态" :error="fieldErrors.status?.[0]">
            <el-select v-model="form.status" aria-label="状态" :disabled="isSaving">
              <el-option label="待办" value="Todo" />
              <el-option label="进行中" value="InProgress" />
              <el-option label="已完成" value="Done" />
            </el-select>
          </el-form-item>

          <el-form-item label="优先级" :error="fieldErrors.priority?.[0]">
            <el-select v-model="form.priority" aria-label="优先级" :disabled="isSaving">
              <el-option label="高" value="High" />
              <el-option label="中" value="Medium" />
              <el-option label="低" value="Low" />
            </el-select>
          </el-form-item>
        </div>

        <div class="form-row">
          <el-form-item label="起始日期" :error="fieldErrors.startDate?.[0]">
            <el-date-picker
              :model-value="form.startDate"
              type="date"
              value-format="YYYY-MM-DD"
              format="YYYY-MM-DD"
              placeholder="选择起始日期"
              clearable
              :disabled="isSaving"
              class="date-picker"
              @update:model-value="onStartDateChange"
            />
          </el-form-item>

          <el-form-item label="预计截止日期" :error="fieldErrors.dueDate?.[0]">
            <el-date-picker
              :model-value="form.dueDate"
              type="date"
              value-format="YYYY-MM-DD"
              format="YYYY-MM-DD"
              placeholder="选择预计截止日期（可选）"
              clearable
              :disabled="isSaving"
              class="date-picker"
              @update:model-value="onDueDateChange"
            />
          </el-form-item>
        </div>

        <div v-if="showCompletionHint" class="completion-hint">
          标记为已完成时，实际完成日期会自动记为当天。
        </div>
      </el-form>
    </form>

    <template #footer>
      <div class="dialog-footer">
        <button type="button" class="dialog-btn" :disabled="isSaving" @click="cancel">取消</button>
        <button
          type="button"
          class="dialog-btn dialog-btn--primary"
          :disabled="isSaving"
          @click="submit"
        >
          {{ isSaving ? '保存中…' : '保存' }}
        </button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.task-form {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dialog-error {
  margin-bottom: 8px;
  padding: 8px 10px;
  border: 1px solid #fecaca;
  border-radius: var(--radius-control);
  background: #fef2f2;
  color: var(--color-danger);
  font-size: 12px;
  line-height: 1.5;
}

.form-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.date-picker {
  width: 100%;
}

.description-hint {
  margin-top: 4px;
  color: var(--color-text-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.completion-hint {
  margin: -4px 0 12px;
  color: var(--color-text-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.dialog-btn {
  min-width: 76px;
  height: 32px;
  padding: 0 16px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-control);
  background: var(--color-bg);
  color: var(--color-text);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.dialog-btn:hover:not(:disabled) {
  border-color: #cbd5e1;
  background: var(--color-bg-muted);
}

.dialog-btn:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.dialog-btn--primary {
  border-color: var(--color-primary);
  background: var(--color-primary);
  color: #fff;
}

.dialog-btn--primary:hover:not(:disabled) {
  border-color: var(--color-primary-hover);
  background: var(--color-primary-hover);
}

:deep(.el-form-item) {
  margin-bottom: 14px;
}

:deep(.el-form-item__label) {
  margin-bottom: 4px;
  color: var(--color-text);
  font-size: 13px;
  font-weight: 500;
}

:deep(.el-select) {
  width: 100%;
}

@media (max-width: 420px) {
  .form-row {
    grid-template-columns: 1fr;
    gap: 0;
  }
}
</style>

<style>
.task-edit-dialog .el-dialog__body {
  max-height: calc(100vh - 150px);
  overflow-y: auto;
}

@media (max-width: 420px) {
  .task-edit-dialog .form-row {
    grid-template-columns: 1fr;
    gap: 0;
  }
}
</style>
