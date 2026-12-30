import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import type { TaskDto, TaskStatus } from '@wintask/shared';
import { invoke } from '@tauri-apps/api/core';
import { deleteTask, getTasks, getTaskProjects, updateTaskStatus } from '../api/tasks';
import { getErrorMessage, isAbortError, isNotFoundError, setApiBaseUrl } from '../api/client';
import { emitTasksChangedTo } from '../composables/useTasksChanged';
import { useDebounce } from '../composables/useDebounce';
import type { ApiStatus, ManagerStatusFilter } from '../types';

export const useManagerStore = defineStore('manager', () => {
  const tasks = ref<TaskDto[]>([]);
  const total = ref(0);
  const page = ref(1);
  const pageSize = ref(20);
  const statusFilter = ref<ManagerStatusFilter>('all');
  // 项目筛选：'all' 全部；'none' 无项目（手动任务）；其他值为具体项目名。
  const projectFilter = ref<string>('all');
  const projects = ref<string[]>([]);
  const searchInput = ref('');
  const appliedSearch = ref('');
  const isLoading = ref(false);
  const errorMessage = ref<string | null>(null);
  const initialized = ref(false);
  const isShown = ref(false);
  const needsRefresh = ref(false);

  let listAbort: AbortController | undefined;
  let requestSeq = 0;
  const pendingIds = new Set<number>();

  const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)));
  const hasPrev = computed(() => page.value > 1);
  const hasNext = computed(() => page.value < totalPages.value);

  async function load(): Promise<void> {
    listAbort?.abort();
    const controller = new AbortController();
    listAbort = controller;
    const seq = ++requestSeq;
    isLoading.value = true;

    try {
      let allowConvergeRetry = true;
      while (true) {
        const response = await getTasks(
          {
            status: statusFilter.value === 'all' ? undefined : [statusFilter.value],
            q: appliedSearch.value || undefined,
            project: projectFilter.value === 'all' ? undefined : projectFilter.value,
            page: page.value,
            pageSize: pageSize.value,
          },
          controller.signal,
        );
        if (seq !== requestSeq) {
          return;
        }

        tasks.value = response.items;
        total.value = response.total;
        errorMessage.value = null;

        const maxPage = Math.max(1, Math.ceil(response.total / pageSize.value));
        if (response.total === 0) {
          page.value = 1;
        }
        if (page.value > maxPage) {
          page.value = maxPage;
          if (allowConvergeRetry) {
            allowConvergeRetry = false;
            continue;
          }
          return;
        }
        break;
      }
      // 项目列表随任务变化刷新（独立请求，失败不影响主列表）。
      await loadProjects(controller.signal);
    } catch (err) {
      if (seq !== requestSeq || isAbortError(err)) {
        return;
      }
      errorMessage.value = getErrorMessage(err);
    } finally {
      if (seq === requestSeq) {
        isLoading.value = false;
      }
    }
  }

  /** 加载项目筛选项（任务中出现过的项目名，去重升序）。 */
  async function loadProjects(signal?: AbortSignal): Promise<void> {
    try {
      const response = await getTaskProjects(signal);
      projects.value = response.items;
    } catch {
      // 项目列表刷新失败不打断主列表与轮询。
    }
  }

  async function applySearch(): Promise<void> {
    appliedSearch.value = searchInput.value.trim();
    page.value = 1;
    await load();
  }

  useDebounce(
    searchInput,
    () => {
      if (searchInput.value.trim() === appliedSearch.value) {
        return;
      }
      void applySearch();
    },
    300,
  );

  async function setStatusFilter(value: ManagerStatusFilter): Promise<void> {
    statusFilter.value = value;
    page.value = 1;
    await load();
  }

  async function setProjectFilter(value: string): Promise<void> {
    projectFilter.value = value || 'all';
    page.value = 1;
    await load();
  }

  async function goPage(target: number): Promise<void> {
    if (!Number.isInteger(target) || target < 1 || target > totalPages.value) {
      return;
    }
    page.value = target;
    await load();
  }

  async function refresh(): Promise<void> {
    await load();
  }

  async function retry(): Promise<void> {
    isLoading.value = true;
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
      isLoading.value = false;
    }
  }

  async function handleManagerShown(): Promise<void> {
    isShown.value = true;
    if (!initialized.value || needsRefresh.value) {
      initialized.value = true;
      needsRefresh.value = false;
      await load();
    }
  }

  function handleManagerHidden(): void {
    isShown.value = false;
  }

  async function handleTasksChanged(source?: string): Promise<void> {
    if (source === 'manager') {
      return;
    }
    needsRefresh.value = true;
    if (isShown.value) {
      needsRefresh.value = false;
      await load();
    }
  }

  async function toggleDone(task: TaskDto): Promise<void> {
    const id = task.id;
    if (pendingIds.has(id)) {
      return;
    }
    pendingIds.add(id);
    errorMessage.value = null;

    const row = tasks.value.find((item) => item.id === id);
    const snapshot = { ...(row ?? task) };
    const targetStatus: TaskStatus =
      snapshot.status === 'Done' ? (snapshot.previousStatus ?? 'Todo') : 'Done';
    const targetPrevious: TaskDto['previousStatus'] =
      targetStatus === 'Done'
        ? snapshot.status === 'Done'
          ? snapshot.previousStatus
          : snapshot.status === 'InProgress'
            ? 'InProgress'
            : 'Todo'
        : null;

    if (row) {
      row.status = targetStatus;
      row.previousStatus = targetPrevious;
    }

    try {
      await updateTaskStatus(id, targetStatus);
      await load();
      await emitTasksChangedTo('widget', 'manager');
    } catch (err) {
      if (isAbortError(err)) {
        return;
      }
      if (isNotFoundError(err)) {
        // 任务已被删除：按已删除处理，收敛页码并刷新，同时通知挂件。
        await load();
        await emitTasksChangedTo('widget', 'manager');
        return;
      }
      const current = tasks.value.find((item) => item.id === id);
      if (current) {
        current.status = snapshot.status;
        current.previousStatus = snapshot.previousStatus;
      }
      errorMessage.value = getErrorMessage(err);
    } finally {
      pendingIds.delete(id);
    }
  }

  async function removeTask(id: number): Promise<void> {
    if (pendingIds.has(id)) {
      return;
    }
    pendingIds.add(id);
    errorMessage.value = null;
    try {
      try {
        await deleteTask(id);
      } catch (err) {
        if (!isNotFoundError(err)) {
          throw err;
        }
      }
      await load();
      await emitTasksChangedTo('widget', 'manager');
    } catch (err) {
      if (isAbortError(err)) {
        return;
      }
      errorMessage.value = getErrorMessage(err);
    } finally {
      pendingIds.delete(id);
    }
  }

  /** 批量删除：逐条调用现有删除接口，404 视为已删除；汇总失败编号并刷新/通知挂件。 */
  async function batchRemoveTasks(
    ids: number[],
  ): Promise<{ deleted: number; failedIds: number[] }> {
    const uniqueIds = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
    if (uniqueIds.length === 0) {
      return { deleted: 0, failedIds: [] };
    }
    errorMessage.value = null;
    let deleted = 0;
    let lastErrorMessage: string | null = null;
    const failedIds: number[] = [];
    for (const id of uniqueIds) {
      if (pendingIds.has(id)) {
        failedIds.push(id);
        continue;
      }
      pendingIds.add(id);
      try {
        try {
          await deleteTask(id);
        } catch (err) {
          if (!isNotFoundError(err)) {
            throw err;
          }
        }
        deleted += 1;
      } catch (err) {
        failedIds.push(id);
        if (!isAbortError(err)) {
          lastErrorMessage = getErrorMessage(err);
        }
      } finally {
        pendingIds.delete(id);
      }
    }
    if (deleted > 0) {
      await load();
      await emitTasksChangedTo('widget', 'manager');
    }
    if (failedIds.length > 0) {
      errorMessage.value = `有 ${failedIds.length} 个任务删除失败${
        lastErrorMessage ? `：${lastErrorMessage}` : ''
      }`;
    }
    return { deleted, failedIds };
  }

  async function afterCreated(): Promise<void> {
    page.value = 1;
    statusFilter.value = 'all';
    projectFilter.value = 'all';
    searchInput.value = '';
    appliedSearch.value = '';
    await load();
    await emitTasksChangedTo('widget', 'manager');
  }

  async function afterEdited(): Promise<void> {
    await load();
    await emitTasksChangedTo('widget', 'manager');
  }

  function abortPending(): void {
    listAbort?.abort();
    requestSeq += 1;
    isLoading.value = false;
  }

  function clearError(): void {
    errorMessage.value = null;
  }

  return {
    tasks,
    total,
    page,
    pageSize,
    statusFilter,
    projectFilter,
    projects,
    searchInput,
    appliedSearch,
    isLoading,
    errorMessage,
    initialized,
    isShown,
    needsRefresh,
    totalPages,
    hasPrev,
    hasNext,
    load,
    loadProjects,
    applySearch,
    setStatusFilter,
    setProjectFilter,
    goPage,
    refresh,
    retry,
    handleManagerShown,
    handleManagerHidden,
    handleTasksChanged,
    toggleDone,
    removeTask,
    batchRemoveTasks,
    afterCreated,
    afterEdited,
    abortPending,
    clearError,
  };
});
