<script setup lang="ts">
import { computed } from 'vue';
import type { TaskPriority } from '@wintask/shared';

const props = withDefaults(
  defineProps<{
    priority: TaskPriority;
    showLabel?: boolean;
  }>(),
  { showLabel: false },
);

const PRIORITY_META: Record<TaskPriority, { label: string; className: string }> = {
  High: { label: '高', className: 'priority--high' },
  Medium: { label: '中', className: 'priority--medium' },
  Low: { label: '低', className: 'priority--low' },
};

const meta = computed(() => PRIORITY_META[props.priority]);
</script>

<template>
  <span
    class="priority"
    :class="meta.className"
    :title="showLabel ? undefined : `优先级：${meta.label}`"
  >
    <span class="priority-dot" />
    <span v-if="showLabel" class="priority-label">{{ meta.label }}</span>
  </span>
</template>

<style scoped>
.priority {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
}

.priority-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentcolor;
}

.priority-label {
  font-weight: 500;
}

.priority--high {
  color: var(--color-priority-high);
}

.priority--medium {
  color: var(--color-priority-medium);
}

.priority--low {
  color: var(--color-priority-low);
}
</style>
