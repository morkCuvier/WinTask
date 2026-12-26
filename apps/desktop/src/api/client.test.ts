import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import {
  ApiError,
  getErrorMessage,
  initApiBaseUrl,
  isAbortError,
  isNotFoundError,
  request,
} from './client';

const mockedInvoke = vi.mocked(invoke);
const fetchMock = vi.fn();

async function captureError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected request to reject');
}

function abortableFetch(): (url: string, init?: RequestInit) => Promise<never> {
  return (_url: string, init?: RequestInit) =>
    new Promise<never>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        reject(new Error('Aborted'));
        return;
      }
      signal?.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
    });
}

describe('api client', () => {
  beforeEach(async () => {
    vi.useRealTimers();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    mockedInvoke.mockReset();
    mockedInvoke.mockResolvedValue({
      locked: false,
      topmost: false,
      autoStart: false,
      apiBaseUrl: 'http://127.0.0.1:5099/',
    });
    await initApiBaseUrl();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('reads apiBaseUrl from get_settings, strips trailing slash and returns JSON', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ hello: 'world' }),
    });

    const result = await request<{ hello: string }>('/api/hello');

    expect(result).toEqual({ hello: 'world' });
    expect(mockedInvoke).toHaveBeenCalledWith('get_settings');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:5099/api/hello',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('normalizes network failures to ApiError(network)', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const error = await captureError(request('/api/tasks'));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      kind: 'network',
      status: 0,
      title: '无法连接到任务服务，请确认后端已启动',
    });
    expect(isAbortError(error)).toBe(false);
    expect(isNotFoundError(error)).toBe(false);
  });

  it('aborts after 10 seconds with ApiError(timeout)', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(abortableFetch());

    const pending = captureError(request('/api/slow'));
    await vi.advanceTimersByTimeAsync(9_999);
    await vi.advanceTimersByTimeAsync(1);
    const error = await pending;

    expect(error).toMatchObject({
      kind: 'timeout',
      status: 0,
      title: '请求超时，请稍后重试',
    });
  });

  it('links external AbortSignal manually and rejects with ApiError(aborted)', async () => {
    fetchMock.mockImplementation(abortableFetch());
    const external = new AbortController();

    const pending = captureError(request('/api/slow', {}, external.signal));
    external.abort();
    const error = await pending;

    expect(error).toMatchObject({ kind: 'aborted', status: 0, title: '请求已取消' });
    expect(isAbortError(error)).toBe(true);

    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    const second = await captureError(request('/api/slow', {}, alreadyAborted.signal));
    expect(second.kind).toBe('aborted');
  });

  it('parses ProblemDetails, falls back for non-JSON errors and handles 204', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({
        title: '请求参数校验失败',
        status: 400,
        errors: { title: ['标题不能为空'] },
      }),
    });
    const badRequest = await captureError(request('/api/tasks'));
    expect(badRequest).toMatchObject({
      kind: 'http',
      status: 400,
      title: '请求参数校验失败',
      errors: { title: ['标题不能为空'] },
    });
    expect(getErrorMessage(badRequest)).toBe('请求参数校验失败');

    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 404,
      json: async () => ({ title: '任务不存在', status: 404 }),
    });
    const notFound = await captureError(request('/api/tasks/99'));
    expect(notFound).toMatchObject({ kind: 'http', status: 404, title: '任务不存在' });
    expect(isNotFoundError(notFound)).toBe(true);

    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => {
        throw new SyntaxError('Unexpected token');
      },
    });
    const serverError = await captureError(request('/api/tasks'));
    expect(serverError).toMatchObject({
      kind: 'http',
      status: 500,
      title: '操作失败，请稍后重试',
    });
    expect(getErrorMessage(new Error('unexpected'))).toBe('操作失败，请稍后重试');

    const json = vi.fn();
    fetchMock.mockResolvedValueOnce({ ok: true, status: 204, json });
    await expect(request<void>('/api/tasks/1', { method: 'DELETE' })).resolves.toBeUndefined();
    expect(json).not.toHaveBeenCalled();
  });
});
