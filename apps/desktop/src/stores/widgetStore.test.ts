import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { TaskDto } from '@wintask/shared';

vi.mock('../api/tasks', () => ({
  getTasks: vi.fn(),
  createTask: vi.fn(),
  deleteTask: vi.fn(),
  updateTaskStatus: vi.fn(),
  getTask: vi.fn(),
  updateTask: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ emitTo: vi.fn(), listen: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import { emitTo } from '@tauri-apps/api/event';
import { createTask, deleteTask, getTasks, updateTaskStatus } from '../api/tasks';
import { ApiError } from '../api/client';
import { useWidgetStore } from './widgetStore';

const mockedGetTasks = vi.mocked(getTasks);
const mockedCreateTask = vi.mocked(createTask);
const mockedDeleteTask = vi.mocked(deleteTask);
const mockedUpdateStatus = vi.mocked(updateTaskStatus);
const mockedInvoke = vi.mocked(invoke);
const mockedEmitTo = vi.mocked(emitTo);

function makeTask(id: number, overrides: Partial<TaskDto> = {}): TaskDto {
  return {
    id,
    title: `任务 ${id}`,
    description: null,
    status: 'Todo',
    previousStatus: null,
    priority: 'Medium',
    startDate: null,
    dueDate: null,
    completedDate: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    source: 'manual',
    project: null,
    activeDetail: null,
    ...overrides,
  };
}

describe('widgetStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mockedGetTasks.mockReset();
    mockedCreateTask.mockReset();
    mockedDeleteTask.mockReset();
    mockedUpdateStatus.mockReset();
    mockedInvoke.mockReset();
    mockedEmitTo.mockReset();

    mockedGetTasks.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50 });
    mockedEmitTo.mockResolvedValue(undefined);
    mockedInvoke.mockResolvedValue({ running: true, owned: true, message: null });
  });

  it('quickAdd ignores empty/whitespace input and sends no request', async () => {
    const store = useWidgetStore();
    store.quickAddText = '   ';

    await store.quickAdd();

    expect(mockedCreateTask).not.toHaveBeenCalled();
    expect(mockedGetTasks).not.toHaveBeenCalled();
    expect(mockedEmitTo).not.toHaveBeenCalled();
    expect(store.quickAddText).toBe('   ');
  });

  it('init waits for ensure_api and only loads when running', async () => {
    const task = makeTask(1);
    let ensured = false;
    mockedInvoke.mockImplementation(async () => {
      ensured = true;
      return { running: true, owned: true, message: null };
    });
    mockedGetTasks.mockImplementation(async () => {
      expect(ensured).toBe(true);
      return { items: [task], total: 1, page: 1, pageSize: 50 };
    });

    const store = useWidgetStore();
    await store.init();

    expect(mockedInvoke).toHaveBeenCalledWith('ensure_api');
    expect(mockedGetTasks).toHaveBeenCalledWith(
      { status: ['Todo', 'InProgress'], page: 1, pageSize: 50 },
      expect.any(AbortSignal),
    );
    expect(store.tasks).toEqual([task]);
    expect(store.total).toBe(1);
    expect(store.unfinishedCount).toBe(1);
    expect(store.hasMore).toBe(false);
    expect(store.errorMessage).toBeNull();
    expect(store.isLoading).toBe(false);
    expect(store.initialized).toBe(true);
  });

  it('init shows ApiStatus.message and skips load when ensure_api is not running', async () => {
    mockedInvoke.mockResolvedValue({
      running: false,
      owned: false,
      message: '未检测到 Node.js 22+，请先安装后重试',
    });
    const store = useWidgetStore();

    await store.init();

    expect(mockedGetTasks).not.toHaveBeenCalled();
    expect(store.errorMessage).toBe('未检测到 Node.js 22+，请先安装后重试');
    expect(store.isLoading).toBe(false);
  });

  it('quickAdd creates a Todo task, clears input, reloads and only notifies manager', async () => {
    const created = makeTask(7, { title: '买牛奶' });
    const refreshed = makeTask(7, { title: '买牛奶' });
    mockedCreateTask.mockResolvedValue(created);
    mockedGetTasks.mockResolvedValue({ items: [refreshed], total: 1, page: 1, pageSize: 50 });

    const store = useWidgetStore();
    store.quickAddText = '  买牛奶  ';
    await store.quickAdd();

    expect(mockedCreateTask).toHaveBeenCalledWith({
      title: '买牛奶',
      status: 'Todo',
      priority: 'Medium',
      dueDate: null,
    });
    expect(store.quickAddText).toBe('');
    expect(store.tasks).toEqual([refreshed]);
    expect(mockedEmitTo).toHaveBeenCalledTimes(1);
    expect(mockedEmitTo).toHaveBeenCalledWith('manager', 'tasks-changed', { source: 'widget' });
    expect(store.isAdding).toBe(false);
  });

  it('quickAdd failure preserves input and shows error without notifying', async () => {
    mockedCreateTask.mockRejectedValue(
      new ApiError('network', 0, '无法连接到任务服务，请确认后端已启动'),
    );
    const store = useWidgetStore();
    store.quickAddText = '保留输入';

    await store.quickAdd();

    expect(store.quickAddText).toBe('保留输入');
    expect(store.errorMessage).toBe('无法连接到任务服务，请确认后端已启动');
    expect(store.isAdding).toBe(false);
    expect(mockedGetTasks).not.toHaveBeenCalled();
    expect(mockedEmitTo).not.toHaveBeenCalled();
  });

  it('toggleDone optimistically removes the row, reloads on success and notifies manager', async () => {
    const task = makeTask(1, { status: 'Todo' });
    let resolvePatch!: (value: TaskDto) => void;
    mockedUpdateStatus.mockImplementation(
      () =>
        new Promise<TaskDto>((resolve) => {
          resolvePatch = resolve;
        }),
    );
    mockedGetTasks.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50 });

    const store = useWidgetStore();
    store.tasks = [task];
    store.total = 1;

    const pending = store.toggleDone(task);
    expect(store.tasks).toEqual([]);
    expect(store.total).toBe(0);
    expect(store.busyIds.has(1)).toBe(true);

    resolvePatch({ ...task, status: 'Done', previousStatus: 'Todo' });
    await pending;

    expect(mockedUpdateStatus).toHaveBeenCalledWith(1, 'Done');
    expect(mockedGetTasks).toHaveBeenCalledTimes(1);
    expect(mockedEmitTo).toHaveBeenCalledWith('manager', 'tasks-changed', { source: 'widget' });
    expect(store.busyIds.has(1)).toBe(false);
  });

  it('toggleDone failure rolls back from server and shows error', async () => {
    const task = makeTask(2, { title: '失败回滚', status: 'Todo' });
    mockedUpdateStatus.mockRejectedValue(
      new ApiError('network', 0, '无法连接到任务服务，请确认后端已启动'),
    );
    mockedGetTasks.mockResolvedValue({ items: [task], total: 1, page: 1, pageSize: 50 });

    const store = useWidgetStore();
    store.tasks = [task];
    store.total = 1;

    await store.toggleDone(task);

    expect(mockedGetTasks).toHaveBeenCalledTimes(1);
    expect(store.tasks).toEqual([task]);
    expect(store.total).toBe(1);
    expect(store.errorMessage).toBe('无法连接到任务服务，请确认后端已启动');
    expect(mockedEmitTo).not.toHaveBeenCalled();
    expect(store.busyIds.has(2)).toBe(false);
  });

  it('ignores tasks-changed from itself and reloads for manager events/widget-shown', async () => {
    const store = useWidgetStore();

    await store.handleTasksChanged('widget');
    expect(mockedGetTasks).not.toHaveBeenCalled();

    await store.handleTasksChanged('manager');
    expect(mockedGetTasks).toHaveBeenCalledTimes(1);

    await store.handleWidgetShown();
    expect(mockedGetTasks).toHaveBeenCalledTimes(2);
  });

  it('removeTask treats 404 as success and notifies manager', async () => {
    mockedDeleteTask.mockRejectedValue(new ApiError('http', 404, '任务不存在'));
    const store = useWidgetStore();

    await store.removeTask(3);

    expect(mockedGetTasks).toHaveBeenCalledTimes(1);
    expect(mockedEmitTo).toHaveBeenCalledWith('manager', 'tasks-changed', { source: 'widget' });
    expect(store.errorMessage).toBeNull();
  });
});
