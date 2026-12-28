import type { TaskStatus } from '@wintask/shared';

/** Rust `settings.rs` 返回的设置（JSON camelCase） */
export interface Settings {
  locked: boolean;
  topmost: boolean;
  autoStart: boolean;
}

/** Rust `api_launcher.rs` 返回的后端状态 */
export interface ApiStatus {
  running: boolean;
  owned: boolean;
  message: string | null;
  /** 本次运行实际使用的 API 基址（旧测试 mock 可缺省） */
  baseUrl?: string;
}

export type DesktopMode = 'attached' | 'floating';

/** Rust `commands.rs` 返回的桌面状态（JSON camelCase） */
export interface DesktopState {
  desiredTopmost: boolean;
  effective: DesktopMode;
  fallbackReason: string | null;
}

export type WindowLabel = 'widget' | 'manager';

export type ManagerStatusFilter = 'all' | TaskStatus;

export interface TasksChangedPayload {
  source?: WindowLabel;
}
