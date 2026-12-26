<script setup lang="ts">
import { computed } from 'vue';
import type { TaskStatus } from '@wintask/shared';

const props = defineProps<{
  status: TaskStatus;
}>();

const STATUS_META: Record<TaskStatus, { label: string; className: string }> = {
  Todo: { label: '待办', className: 'status-tag--todo' },
  InProgress: { label: '进行中', className: 'status-tag--progress' },
  Done: { label: '已完成', className: 'status-tag--done' },
};

const meta = computed(() => STATUS_META[props.status]);
</script>

<template>
  <span class="status-tag" :class="meta.className">
    <span class="status-dot" />
    {{ meta.label }}
  </span>
</template>

<style scoped>
.status-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 9px;
  border-radius: 11px;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
}

.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentcolor;
}

.status-tag--todo {
  background: var(--color-status-todo-bg);
  color: var(--color-status-todo-fg);
}

.status-tag--progress {
  background: var(--color-status-progress-bg);
  color: var(--color-status-progress-fg);
}

.status-tag--done {
  background: var(--color-status-done-bg);
  color: var(--color-status-done-fg);
}
</style>
