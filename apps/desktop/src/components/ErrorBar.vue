<script setup lang="ts">
defineProps<{
  message: string;
  showRetry?: boolean;
  closable?: boolean;
}>();

const emit = defineEmits<{
  retry: [];
  close: [];
}>();
</script>

<template>
  <div class="error-bar" role="alert">
    <span class="error-text">{{ message }}</span>
    <div class="error-actions">
      <button v-if="showRetry" type="button" class="error-action" @click="emit('retry')">重试</button>
      <button
        v-if="closable"
        type="button"
        class="error-close"
        aria-label="关闭错误提示"
        @click="emit('close')"
      >
        ×
      </button>
    </div>
  </div>
</template>

<style scoped>
.error-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid #fecaca;
  border-radius: var(--radius-control);
  background: #fef2f2;
  color: var(--color-danger);
  font-size: 12px;
  line-height: 1.4;
}

.error-text {
  flex: 1;
  min-width: 0;
  word-break: break-word;
}

.error-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.error-action {
  padding: 2px 6px;
  border: 1px solid currentcolor;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.error-action:hover {
  background: rgb(220 38 38 / 8%);
}

.error-close {
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

.error-close:hover {
  background: rgb(220 38 38 / 10%);
}
</style>
