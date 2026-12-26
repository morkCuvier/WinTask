<script setup lang="ts">
import { useTemplateRef } from 'vue';

const visible = defineModel<boolean>({ required: true });
const props = defineProps<{
  taskTitle: string;
}>();

const emit = defineEmits<{
  confirm: [];
}>();

const cancelRef = useTemplateRef<HTMLButtonElement>('cancelRef');

function focusCancel(): void {
  cancelRef.value?.focus();
}
</script>

<template>
  <el-dialog
    v-model="visible"
    title="删除任务"
    width="min(400px, calc(100vw - 24px))"
    append-to-body
    :close-on-click-modal="false"
    @opened="focusCancel"
  >
    <p class="confirm-body">确定要删除「{{ props.taskTitle }}」吗？删除后不可恢复。</p>
    <template #footer>
      <div class="confirm-footer">
        <button ref="cancelRef" type="button" class="confirm-btn" @click="visible = false">
          取消
        </button>
        <button type="button" class="confirm-btn confirm-btn--danger" @click="emit('confirm')">
          删除
        </button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.confirm-body {
  margin: 0;
  color: var(--color-text);
  font-size: 13px;
  line-height: 1.6;
}

.confirm-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.confirm-btn {
  min-width: 72px;
  height: 32px;
  padding: 0 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-control);
  background: var(--color-bg);
  color: var(--color-text);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.confirm-btn:hover {
  border-color: #cbd5e1;
  background: var(--color-bg-muted);
}

.confirm-btn--danger {
  border-color: var(--color-danger);
  background: var(--color-danger);
  color: #fff;
}

.confirm-btn--danger:hover {
  border-color: #b91c1c;
  background: #b91c1c;
}
</style>
