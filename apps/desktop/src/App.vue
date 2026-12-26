<script setup lang="ts">
import { getCurrentWindow } from '@tauri-apps/api/window';
import WidgetView from './views/WidgetView.vue';
import ManagerView from './views/ManagerView.vue';

// Explorer 重启后挂件会以 widget2/widget3… 重建，不能用 label === 'widget' 精确判断。
const label = '__TAURI_INTERNALS__' in window ? getCurrentWindow().label : 'widget';
</script>

<template>
  <WidgetView v-if="label.startsWith('widget')" />
  <ManagerView v-else-if="label === 'manager'" />
  <div v-else class="unknown-window">未知窗口：{{ label }}</div>
</template>

<style scoped>
.unknown-window {
  padding: 24px;
  color: var(--color-text);
  font-family: var(--font-family-base);
}
</style>
