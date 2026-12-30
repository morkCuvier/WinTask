import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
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
import { getTasks } from '../api/tasks';
import { ApiError } from '../api/client';
import { useManagerStore } from './managerStore';

const mockedGetTasks = vi.mocked(getTasks);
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
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    source: 'manual',
    activeDetail: null,
    ...overrides,
  };
}

describe('managerStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mockedGetTasks.mockReset();
    mockedInvoke.mockReset();
    mockedEmitTo.mockReset();

    mockedGetTasks.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    mockedEmitTo.mockResolvedValue(undefined);
    mockedInvoke.mockImplementation(async (command: string) => {
      if (command === 'get_widget_label') {
        return 'widget2';
      }
      if (command === 'ensure_api') {
        return { running: true, owned: true, message: null };
      }
      return undefined;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not request anything before manager-shown', () => {
    const store = useManagerStore();

    expect(mockedGetTasks).not.toHaveBeenCalled();
    expect(store.isShown).toBe(false);
    expect(store.initialized).toBe(false);
    expect(store.total).toBe(0);
    expect(store.page).toBe(1);
    expect(store.pageSize).toBe(20);
  });

  it('marks dirty without requesting while hidden, loads on shown and refreshes when shown again', async () => {
    const store = useManagerStore();

    await store.handleTasksChanged('widget');
    expect(mockedGetTasks).not.toHaveBeenCalled();
    expect(store.needsRefresh).toBe(true);

    mockedGetTasks.mockResolvedValueOnce({ items: [makeTask(1)], total: 1, page: 1, pageSize: 20 });
    await store.handleManagerShown();
    expect(store.isShown).toBe(true);
    expect(store.initialized).toBe(true);
    expect(store.needsRefresh).toBe(false);
    expect(mockedGetTasks).toHaveBeenCalledTimes(1);

    await store.handleManagerShown();
    expect(mockedGetTasks).toHaveBeenCalledTimes(1);

    store.handleManagerHidden();
    expect(store.isShown).toBe(false);

    await store.handleTasksChanged('widget');
    expect(store.needsRefresh).toBe(true);
    expect(mockedGetTasks).toHaveBeenCalledTimes(1);

    await store.handleManagerShown();
    expect(mockedGetTasks).toHaveBeenCalledTimes(2);
    expect(store.needsRefresh).toBe(false);
  });

  it('ignores tasks-changed whose source is manager', async () => {
    const store = useManagerStore();
    await store.handleManagerShown();
    expect(mockedGetTasks).toHaveBeenCalledTimes(1);

    await store.handleTasksChanged('manager');

    expect(mockedGetTasks).toHaveBeenCalledTimes(1);
    expect(store.needsRefresh).toBe(false);
  });

  it('converges page to the last valid page and refetches once after external changes', async () => {
    const store = useManagerStore();
    mockedGetTasks
      .mockResolvedValueOnce({ items: [makeTask(1)], total: 60, page: 1, pageSize: 20 })
      .mockResolvedValueOnce({ items: [makeTask(41)], total: 60, page: 3, pageSize: 20 });

    await store.handleManagerShown();
    expect(store.totalPages).toBe(3);
    await store.goPage(3);
    expect(store.page).toBe(3);
    expect(mockedGetTasks).toHaveBeenCalledTimes(2);

    mockedGetTasks
      .mockResolvedValueOnce({ items: [], total: 25, page: 3, pageSize: 20 })
      .mockResolvedValueOnce({ items: [makeTask(21)], total: 25, page: 2, pageSize: 20 });

    await store.handleTasksChanged('widget');

    expect(mockedGetTasks).toHaveBeenCalledTimes(4);
    expect(mockedGetTasks).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({ page: 2 }),
      expect.any(AbortSignal),
    );
    expect(store.page).toBe(2);
    expect(store.total).toBe(25);
    expect(store.totalPages).toBe(2);
    expect(store.tasks).toEqual([makeTask(21)]);
  });

  it('resets page/filter/search and after creating, then notifies the current widget label', async () => {
    const store = useManagerStore();
    store.statusFilter = 'Done';
    store.searchInput = 'abc';
    store.appliedSearch = 'abc';
    store.page = 2;

    await store.afterCreated();

    expect(store.statusFilter).toBe('all');
    expect(store.searchInput).toBe('');
    expect(store.appliedSearch).toBe('');
    expect(store.page).toBe(1);
    expect(mockedGetTasks).toHaveBeenLastCalledWith(
      { status: undefined, q: undefined, page: 1, pageSize: 20 },
      expect.any(AbortSignal),
    );
    expect(mockedInvoke).toHaveBeenCalledWith('get_widget_label');
    expect(mockedEmitTo).toHaveBeenCalledWith('widget2', 'tasks-changed', { source: 'manager' });
  });

  it('keeps page/filter/search after editing and notifies the current widget label', async () => {
    const store = useManagerStore();
    store.page = 2;
    store.statusFilter = 'Done';
    store.searchInput = 'x';
    store.appliedSearch = 'x';
    mockedGetTasks.mockResolvedValueOnce({ items: [], total: 25, page: 2, pageSize: 20 });

    await store.afterEdited();

    expect(store.page).toBe(2);
    expect(store.statusFilter).toBe('Done');
    expect(store.searchInput).toBe('x');
    expect(store.appliedSearch).toBe('x');
    expect(mockedGetTasks).toHaveBeenLastCalledWith(
      { status: ['Done'], q: 'x', page: 2, pageSize: 20 },
      expect.any(AbortSignal),
    );
    expect(mockedEmitTo).toHaveBeenCalledWith('widget2', 'tasks-changed', { source: 'manager' });
  });

  it('silently ignores aborted requests and keeps the latest response', async () => {
    const store = useManagerStore();
    mockedGetTasks
      .mockRejectedValueOnce(new ApiError('aborted', 0, '请求已取消'))
      .mockResolvedValueOnce({ items: [makeTask(9)], total: 1, page: 1, pageSize: 20 });

    await Promise.all([store.load(), store.load()]);

    expect(mockedGetTasks).toHaveBeenCalledTimes(2);
    expect(store.tasks).toEqual([makeTask(9)]);
    expect(store.errorMessage).toBeNull();
    expect(store.isLoading).toBe(false);
  });

  it('debounces searchInput by 300ms before applying search', async () => {
    vi.useFakeTimers();
    const store = useManagerStore();
    mockedGetTasks.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });

    store.searchInput = '  report  ';
    await nextTick();
    await vi.advanceTimersByTimeAsync(299);
    expect(mockedGetTasks).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(mockedGetTasks).toHaveBeenCalledTimes(1);
    expect(mockedGetTasks).toHaveBeenCalledWith(
      { status: undefined, q: 'report', page: 1, pageSize: 20 },
      expect.any(AbortSignal),
    );
    expect(store.appliedSearch).toBe('report');
  });
});
