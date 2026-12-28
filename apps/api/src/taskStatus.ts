import type { TaskStatus } from '@wintask/shared';

export type PreviousStatus = 'Todo' | 'InProgress' | null;

/** 状态流转规则：与 PATCH 的 SQL CASE 保持一致（非 Done→Done 记录原状态；Done→非 Done 清空；其余保持）。 */
export function nextPreviousStatus(
  oldStatus: string,
  oldPreviousStatus: string | null,
  newStatus: TaskStatus,
): PreviousStatus {
  if (oldStatus !== 'Done' && newStatus === 'Done') {
    return oldStatus === 'InProgress' ? 'InProgress' : 'Todo';
  }
  if (oldStatus === 'Done' && newStatus !== 'Done') {
    return null;
  }
  return oldPreviousStatus === 'Todo' || oldPreviousStatus === 'InProgress'
    ? oldPreviousStatus
    : null;
}
