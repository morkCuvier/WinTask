import { invoke } from '@tauri-apps/api/core';

export type ApiErrorKind = 'aborted' | 'timeout' | 'network' | 'http';

export class ApiError extends Error {
  constructor(
    public kind: ApiErrorKind,
    public status: number,
    public title: string,
    public errors?: Record<string, string[]>,
  ) {
    super(title);
    this.name = 'ApiError';
  }
}

const REQUEST_TIMEOUT_MS = 10_000;
let apiBaseUrl = 'http://127.0.0.1:5080';

/** 单一来源：Rust 端解析的实际 API 基址（仅本机回环地址），不读取 VITE_API_BASE。 */
export async function initApiBaseUrl(): Promise<void> {
  const baseUrl = await invoke<string>('get_api_base_url');
  setApiBaseUrl(baseUrl);
}

/** 更新当前 API 基址（ensure_api 返回的 baseUrl 可能在重试后变化）。 */
export function setApiBaseUrl(baseUrl: string): void {
  apiBaseUrl = baseUrl.replace(/\/+$/, '');
}

export function isAbortError(error: unknown): boolean {
  return error instanceof ApiError && error.kind === 'aborted';
}

export function isNotFoundError(error: unknown): boolean {
  return error instanceof ApiError && error.kind === 'http' && error.status === 404;
}

export function getErrorMessage(error: unknown): string {
  return error instanceof ApiError ? error.title : '操作失败，请稍后重试';
}

/**
 * 统一请求封装：10s 超时 + 外部 signal 手动联动（不依赖 AbortSignal.any，兼容老 WebView2）。
 * 错误归一化为 ApiError；204 返回 undefined。
 */
export async function request<T>(
  path: string,
  init: RequestInit = {},
  signal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  let abortedByCaller = false;
  let timedOut = false;

  const onExternalAbort = () => {
    abortedByCaller = true;
    controller.abort();
  };

  if (signal) {
    if (signal.aborted) {
      onExternalAbort();
    } else {
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(`${apiBaseUrl}${path}`, {
      ...init,
      signal: controller.signal,
    });

    if (response.status === 204) {
      return undefined as T;
    }

    if (!response.ok) {
      let title = '操作失败，请稍后重试';
      let errors: Record<string, string[]> | undefined;
      try {
        const body = (await response.json()) as { title?: unknown; errors?: unknown } | null;
        if (body && typeof body.title === 'string' && body.title.trim()) {
          title = body.title;
        }
        if (body && body.errors && typeof body.errors === 'object' && !Array.isArray(body.errors)) {
          errors = body.errors as Record<string, string[]>;
        }
      } catch {
        // 非 JSON / 非 ProblemDetails：保留兜底文案
      }
      throw new ApiError('http', response.status, title, errors);
    }

    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    if (abortedByCaller) {
      throw new ApiError('aborted', 0, '请求已取消');
    }
    if (timedOut) {
      throw new ApiError('timeout', 0, '请求超时，请稍后重试');
    }
    throw new ApiError('network', 0, '无法连接到任务服务，请确认后端已启动');
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}
