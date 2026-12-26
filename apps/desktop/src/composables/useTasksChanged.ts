import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { onMounted, onUnmounted } from 'vue';
import type { WindowLabel } from '../types';

export type { TasksChangedPayload, WindowLabel } from '../types';

/**
 * 只定向发给另一个窗口，不用 emit()（emit 会广播回自身，导致重复拉取）。
 * 目标是挂件时先取当前 widget label（Explorer 重启后可能是 widget2/widget3…）。
 */
export async function emitTasksChangedTo(
  target: WindowLabel,
  source: WindowLabel,
): Promise<void> {
  const targetLabel = target === 'manager' ? 'manager' : await invoke<string>('get_widget_label');
  await emitTo(targetLabel, 'tasks-changed', { source });
}

/** 在组件挂载时注册 Tauri 事件监听，卸载时清理；异步注册晚于卸载时会自动退订。 */
export function useTauriEvent<T = unknown>(
  event: string,
  handler: (payload?: T) => void,
): void {
  let unlisten: (() => void) | undefined;
  let disposed = false;

  onMounted(() => {
    void (async () => {
      try {
        const stop = await listen<T>(event, (e) => handler(e.payload as T | undefined));
        if (disposed) {
          stop();
        } else {
          unlisten = stop;
        }
      } catch (err) {
        console.error(`监听事件 ${event} 失败`, err);
      }
    })();
  });

  onUnmounted(() => {
    disposed = true;
    unlisten?.();
    unlisten = undefined;
  });
}
