import type { TaskStatus } from '@wintask/shared';

/** Rust `settings.rs` 返回的设置（JSON camelCase） */
export interface Settings {
  locked: boolean;
  topmost: boolean;
  autoStart: boolean;
  apiBaseUrl: string;
}

/** Rust `api_launcher.rs` 返回的后端状态 */
export interface ApiStatus {
  running: boolean;
  owned: boolean;
  message: string | null;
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
