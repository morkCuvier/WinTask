<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef } from 'vue';
import type { DesktopState, Settings } from '../types';

const props = defineProps<{
  settings: Settings;
  desktopState: DesktopState | null;
}>();

const emit = defineEmits<{
  'new-task': [];
  'open-manager': [];
  refresh: [];
  'toggle-lock': [];
  'toggle-topmost': [];
  'toggle-autostart': [];
  exit: [];
}>();

const open = ref(false);
const rootRef = useTemplateRef<HTMLElement>('rootRef');

const modeText = computed(() => {
  if (props.settings.topmost) {
    return '当前模式：置顶悬浮';
  }
  if (props.desktopState?.effective === 'attached') {
    return '当前模式：桌面层';
  }
  return '当前模式：悬浮模式（桌面挂靠失败）';
});

function toggleMenu(): void {
  open.value = !open.value;
}

function onNewTask(): void {
  open.value = false;
  emit('new-task');
}

function onOpenManager(): void {
  open.value = false;
  emit('open-manager');
}

function onRefresh(): void {
  open.value = false;
  emit('refresh');
}

function onToggleLock(): void {
  open.value = false;
  emit('toggle-lock');
}

function onToggleTopmost(): void {
  open.value = false;
  emit('toggle-topmost');
}

function onToggleAutostart(): void {
  open.value = false;
  emit('toggle-autostart');
}

function onExit(): void {
  open.value = false;
  emit('exit');
}

function onDocumentClick(event: MouseEvent): void {
  const target = event.target as Node | null;
  if (open.value && rootRef.value && target && !rootRef.value.contains(target)) {
    open.value = false;
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    open.value = false;
  }
}

onMounted(() => {
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('keydown', onKeydown);
});

onUnmounted(() => {
  document.removeEventListener('click', onDocumentClick);
  document.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div ref="rootRef" class="widget-menu">
    <button
      type="button"
      class="menu-trigger"
      aria-label="挂件菜单"
      :aria-expanded="open"
      title="更多"
      @click.stop="toggleMenu"
    >
      ⋯
    </button>

    <div v-if="open" class="menu-panel" role="menu">
      <button type="button" role="menuitem" class="menu-item" @click="onNewTask">
        新建任务…
      </button>
      <button type="button" role="menuitem" class="menu-item" @click="onOpenManager">
        打开完整窗口
      </button>
      <button type="button" role="menuitem" class="menu-item" @click="onRefresh">刷新</button>
      <div class="menu-divider" />
      <button
        type="button"
        role="menuitemcheckbox"
        :aria-checked="settings.locked"
        class="menu-item menu-check"
        @click="onToggleLock"
      >
        <span class="menu-check-mark">{{ settings.locked ? '✓' : '' }}</span>
        锁定位置
      </button>
      <button
        type="button"
        role="menuitemcheckbox"
        :aria-checked="settings.topmost"
        class="menu-item menu-check"
        @click="onToggleTopmost"
      >
        <span class="menu-check-mark">{{ settings.topmost ? '✓' : '' }}</span>
        置顶显示
      </button>
      <button
        type="button"
        role="menuitemcheckbox"
        :aria-checked="settings.autoStart"
        class="menu-item menu-check"
        @click="onToggleAutostart"
      >
        <span class="menu-check-mark">{{ settings.autoStart ? '✓' : '' }}</span>
        开机启动
      </button>
      <div class="menu-divider" />
      <button type="button" role="menuitem" class="menu-item menu-danger" @click="onExit">
        退出
      </button>
      <div class="menu-status">{{ modeText }}</div>
    </div>
  </div>
</template>

<style scoped>
.widget-menu {
  position: relative;
  flex-shrink: 0;
}

.menu-trigger {
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}

.menu-trigger:hover {
  background: var(--color-bg-muted);
  color: var(--color-text);
}

.menu-panel {
  position: absolute;
  top: 32px;
  right: 0;
  z-index: 200;
  width: 196px;
  padding: 6px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-bg);
  box-shadow: 0 8px 24px rgb(15 23 42 / 16%);
}

.menu-item {
  display: flex;
  align-items: center;
  width: 100%;
  padding: 7px 8px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.menu-item:hover {
  background: var(--color-bg-muted);
}

.menu-check {
  gap: 6px;
}

.menu-check-mark {
  display: inline-block;
  width: 12px;
  color: var(--color-primary);
  font-weight: 700;
}

.menu-divider {
  height: 1px;
  margin: 4px 0;
  background: var(--color-border);
}

.menu-danger {
  color: var(--color-danger);
}

.menu-danger:hover {
  background: #fef2f2;
}

.menu-status {
  padding: 6px 8px 2px;
  color: var(--color-text-secondary);
  font-size: 11px;
  line-height: 1.4;
}
</style>
