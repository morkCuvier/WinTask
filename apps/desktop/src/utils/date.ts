import type { TaskDto } from '@wintask/shared';

function toDateString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 本地时区的 YYYY-MM-DD，不用 toISOString() 以避免 UTC 偏移。 */
export function todayLocal(): string {
  return toDateString(new Date());
}

/** 在 YYYY-MM-DD 上加天数，按本地日期计算（自动处理跨月/跨年）。 */
export function addDaysLocal(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  return toDateString(new Date(year, month - 1, day + days));
}

export function isValidDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return (
    date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
  );
}

export function isOverdue(task: TaskDto): boolean {
  return task.status !== 'Done' && task.dueDate !== null && task.dueDate < todayLocal();
}

export function isDueSoon(task: TaskDto): boolean {
  if (task.status === 'Done' || task.dueDate === null) {
    return false;
  }
  const today = todayLocal();
  return task.dueDate >= today && task.dueDate <= addDaysLocal(today, 3);
}

export function formatDueDate(dueDate: string): string {
  return dueDate;
}

/** 挂件：当年显示 MM-DD，跨年显示 YYYY-MM-DD。 */
export function formatDueDateShort(dueDate: string): string {
  const currentYear = String(new Date().getFullYear());
  return dueDate.startsWith(`${currentYear}-`) ? dueDate.slice(5) : dueDate;
}
