<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import type { TaskDto } from '@wintask/shared';
import PriorityDot from './PriorityDot.vue';
import { formatDueDateShort, isDueSoon, isOverdue } from '../utils/date';

const props = defineProps<{
  task: TaskDto;
  busy: boolean;
}>();

const emit = defineEmits<{
  toggle: [];
  edit: [];
  remove: [];
}>();

const menuVisible = ref(false);
const menuX = ref(0);
const menuY = ref(0);

const dueClass = computed(() => {
  if (isOverdue(props.task)) {
    return 'task-due--overdue';
  }
  if (isDueSoon(props.task)) {
    return 'task-due--soon';
  }
  return '';
});

const dueLabel = computed(() => (props.task.dueDate ? formatDueDateShort(props.task.dueDate) : ''));

function openMenu(event: MouseEvent): void {
  menuX.value = Math.min(event.clientX, window.innerWidth - 110);
  menuY.value = Math.min(event.clientY, window.innerHeight - 76);
  menuVisible.value = true;
}

function closeMenu(): void {
  menuVisible.value = false;
}

function handleEdit(): void {
  closeMenu();
  emit('edit');
}

function handleRemove(): void {
  closeMenu();
  emit('remove');
}

async function handleOpenManager(): Promise<void> {
  try {
    await invoke('show_manager');
  } catch (err) {
    console.error('打开管理窗口失败', err);
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    closeMenu();
  }
}

onMounted(() => {
  document.addEventListener('click', closeMenu);
  document.addEventListener('keydown', onKeydown);
});

onUnmounted(() => {
  document.removeEventListener('click', closeMenu);
  document.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div class="task-row" :class="{ 'task-row--busy': busy }" @contextmenu.prevent="openMenu">
    <el-checkbox
      class="task-check"
      :model-value="false"
      :disabled="busy"
      :aria-label="`完成任务：${task.title}`"
      @change="emit('toggle')"
      @click.stop
    />
    <div class="task-main">
      <button
        type="button"
        class="task-title"
        :title="task.title"
        @click="emit('edit')"
        @dblclick.stop="handleOpenManager"
      >
        {{ task.title }}
      </button>
      <div v-if="task.source === 'opencode' || task.activeDetail" class="task-sub">
        <span v-if="task.source === 'opencode'" class="task-source">OpenCode</span>
        <span v-if="task.activeDetail" class="task-detail">{{ task.activeDetail }}</span>
      </div>
    </div>
    <PriorityDot v-if="task.priority === 'High'" :priority="task.priority" class="task-priority" />
    <span v-if="task.dueDate" class="task-due" :class="dueClass">{{ dueLabel }}</span>
    <button
      type="button"
      class="task-delete"
      aria-label="删除任务"
      title="删除任务"
      @click.stop="emit('remove')"
    >
      ×
    </button>

    <div
      v-if="menuVisible"
      class="context-menu"
      role="menu"
      :style="{ left: `${menuX}px`, top: `${menuY}px` }"
      @click.stop
    >
      <button type="button" role="menuitem" class="context-menu-item" @click="handleEdit">
        编辑
      </button>
      <button
        type="button"
        role="menuitem"
        class="context-menu-item context-menu-item--danger"
        @click="handleRemove"
      >
        删除
      </button>
    </div>
  </div>
</template>

<style scoped>
.task-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 36px;
  padding: 4px 2px;
  border-bottom: 1px solid #f1f5f9;
}

.task-row:last-child {
  border-bottom: none;
}

.task-row:hover {
  background: var(--color-bg-muted);
}

.task-row--busy {
  opacity: 0.6;
}

.task-check {
  flex-shrink: 0;
  height: 24px;
  margin-right: 2px;
}

.task-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  gap: 1px;
}

.task-title {
  width: 100%;
  min-width: 0;
  padding: 2px;
  overflow: hidden;
  border: none;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: 13px;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.task-title:hover {
  color: var(--color-primary);
}

.task-sub {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding: 0 2px;
  overflow: hidden;
  color: var(--color-text-secondary);
  font-size: 11px;
  line-height: 1.3;
  white-space: nowrap;
}

.task-source {
  flex-shrink: 0;
  padding: 0 4px;
  border-radius: 4px;
  background: #eef2ff;
  color: #4338ca;
  font-size: 10px;
}

.task-detail {
  overflow: hidden;
  text-overflow: ellipsis;
}

.task-priority {
  flex-shrink: 0;
  margin-right: 2px;
}

.task-due {
  flex-shrink: 0;
  color: var(--color-text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.task-due--overdue {
  color: var(--color-danger);
}

.task-due--soon {
  color: var(--color-warning);
}

.task-delete {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s ease;
}

.task-row:hover .task-delete,
.task-delete:focus-visible {
  opacity: 1;
}

.task-delete:hover {
  background: #fee2e2;
  color: var(--color-danger);
}

.context-menu {
  position: fixed;
  z-index: 3000;
  min-width: 96px;
  padding: 4px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-bg);
  box-shadow: 0 6px 18px rgb(15 23 42 / 16%);
}

.context-menu-item {
  display: block;
  width: 100%;
  padding: 6px 10px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.context-menu-item:hover {
  background: var(--color-bg-muted);
}

.context-menu-item--danger {
  color: var(--color-danger);
}

.context-menu-item--danger:hover {
  background: #fef2f2;
}
</style>
