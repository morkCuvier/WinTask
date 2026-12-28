import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import type { TaskDto } from '@wintask/shared';
import { invoke } from '@tauri-apps/api/core';
import { createTask, deleteTask, getTasks, updateTaskStatus } from '../api/tasks';
import {
  ApiError,
  getErrorMessage,
  isAbortError,
  isNotFoundError,
  setApiBaseUrl,
} from '../api/client';
import { emitTasksChangedTo } from '../composables/useTasksChanged';
import type { ApiStatus } from '../types';

export const useWidgetStore = defineStore('widget', () => {
  const tasks = ref<TaskDto[]>([]);
  const total = ref(0);
  const quickAddText = ref('');
  const isLoading = ref(false);
  const isAdding = ref(false);
  const errorMessage = ref<string | null>(null);
  const busyIds = ref(new Set<number>());
  const initialized = ref(false);

  let widgetAbort: AbortController | undefined;
  let widgetRequestSeq = 0;

  const unfinishedCount = computed(() => total.value);
  const hasMore = computed(() => total.value > tasks.value.length);

  async function load(): Promise<void> {
    widgetAbort?.abort();
    const controller = new AbortController();
    widgetAbort = controller;
    const seq = ++widgetRequestSeq;
    isLoading.value = true;

    try {
      const response = await getTasks(
        { status: ['Todo', 'InProgress'], page: 1, pageSize: 50 },
        controller.signal,
      );
      if (seq !== widgetRequestSeq) {
        return;
      }
      tasks.value = response.items;
      total.value = response.total;
      errorMessage.value = null;
    } catch (err) {
      if (seq !== widgetRequestSeq || isAbortError(err)) {
        return;
      }
      errorMessage.value = getErrorMessage(err);
    } finally {
      if (seq === widgetRequestSeq) {
        isLoading.value = false;
      }
    }
  }

  async function init(): Promise<void> {
    isLoading.value = true;
    errorMessage.value = null;
    try {
      const status = await invoke<ApiStatus>('ensure_api');
      if (status.running) {
        // 重试后端口可能变化，以 ensure_api 返回的实际基址为准。
        if (status.baseUrl) {
          setApiBaseUrl(status.baseUrl);
        }
        await load();
      } else {
        errorMessage.value = status.message ?? '无法连接到任务服务，请确认后端已启动';
      }
    } catch (err) {
      console.error('ensure_api 调用失败', err);
      errorMessage.value = '无法连接到任务服务，请确认后端已启动';
    } finally {
      initialized.value = true;
      isLoading.value = false;
    }
  }

  async function retry(): Promise<void> {
    await init();
  }

  async function quickAdd(): Promise<void> {
    const title = quickAddText.value.trim();
    if (!title || isAdding.value) {
      return;
    }
    isAdding.value = true;
    errorMessage.value = null;
    try {
      await createTask({ title, status: 'Todo', priority: 'Medium', dueDate: null });
      quickAddText.value = '';
      await load();
      await emitTasksChangedTo('manager', 'widget');
    } catch (err) {
      if (isAbortError(err)) {
        return;
      }
      errorMessage.value = getErrorMessage(err);
    } finally {
      isAdding.value = false;
    }
  }

  async function toggleDone(task: TaskDto): Promise<void> {
    const id = task.id;
    if (busyIds.value.has(id)) {
      return;
    }
    busyIds.value.add(id);
    errorMessage.value = null;

    const hadTask = tasks.value.some((item) => item.id === id);
    tasks.value = tasks.value.filter((item) => item.id !== id);
    if (hadTask) {
      total.value = Math.max(0, total.value - 1);
    }

    try {
      await updateTaskStatus(id, 'Done');
      await load();
      await emitTasksChangedTo('manager', 'widget');
    } catch (err) {
      if (isAbortError(err)) {
        return;
      }
      if (isNotFoundError(err)) {
        await load();
        await emitTasksChangedTo('manager', 'widget');
        return;
      }
      // 失败回滚为服务端状态，再展示错误（load 成功会清空 errorMessage）。
      await load();
      errorMessage.value = getErrorMessage(err);
    } finally {
      busyIds.value.delete(id);
    }
  }

  async function removeTask(id: number): Promise<void> {
    if (busyIds.value.has(id)) {
      return;
    }
    busyIds.value.add(id);
    errorMessage.value = null;
    try {
      try {
        await deleteTask(id);
      } catch (err) {
        // 挂件删除遇 404 视为已删除，按成功处理。
        if (!(err instanceof ApiError && err.kind === 'http' && err.status === 404)) {
          throw err;
        }
      }
      await load();
      await emitTasksChangedTo('manager', 'widget');
    } catch (err) {
      if (isAbortError(err)) {
        return;
      }
      errorMessage.value = getErrorMessage(err);
    } finally {
      busyIds.value.delete(id);
    }
  }

  async function afterEdited(): Promise<void> {
    await load();
    await emitTasksChangedTo('manager', 'widget');
  }

  async function handleTasksChanged(source?: string): Promise<void> {
    if (source === 'widget') {
      return;
    }
    await load();
  }

  async function handleWidgetShown(): Promise<void> {
    await load();
  }

  function abortPending(): void {
    widgetAbort?.abort();
    widgetRequestSeq += 1;
    isLoading.value = false;
  }

  function clearError(): void {
    errorMessage.value = null;
  }

  function setError(message: string): void {
    errorMessage.value = message;
  }

  return {
    tasks,
    total,
    quickAddText,
    isLoading,
    isAdding,
    errorMessage,
    busyIds,
    initialized,
    unfinishedCount,
    hasMore,
    init,
    retry,
    load,
    quickAdd,
    toggleDone,
    removeTask,
    afterEdited,
    handleTasksChanged,
    handleWidgetShown,
    abortPending,
    clearError,
    setError,
  };
});
