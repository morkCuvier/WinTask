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

/**
 * 实际完成日期规则：非 Done→Done 自动记为当天；
 * 已完成再次完成保留原日期（历史已完成任务保持 null）；变为非 Done 清空。
 */
export function nextCompletedDate(
  oldStatus: string,
  newStatus: TaskStatus,
  oldCompletedDate: string | null,
  today: string,
): string | null {
  if (newStatus !== 'Done') {
    return null;
  }
  if (oldStatus === 'Done') {
    return oldCompletedDate;
  }
  return today;
}
