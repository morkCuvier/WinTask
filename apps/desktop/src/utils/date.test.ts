import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskDto } from '@wintask/shared';
import {
  addDaysLocal,
  formatDueDate,
  formatDueDateShort,
  isDueSoon,
  isOverdue,
  isValidDateString,
  todayLocal,
} from './date';

function makeTask(overrides: Partial<TaskDto> = {}): TaskDto {
  return {
    id: 1,
    title: '示例任务',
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

describe('date utils', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 26, 12, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('todayLocal returns the local calendar date without UTC conversion', () => {
    expect(todayLocal()).toBe('2026-12-26');
    vi.setSystemTime(new Date(2026, 0, 1, 0, 30, 0));
    expect(todayLocal()).toBe('2026-01-01');
  });

  it('addDaysLocal handles month and year boundaries', () => {
    expect(addDaysLocal('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDaysLocal('2026-02-28', 1)).toBe('2026-03-01');
  });

  it('validates real calendar dates', () => {
    expect(isValidDateString('2028-02-29')).toBe(true);
    expect(isValidDateString('2026-02-31')).toBe(false);
    expect(isValidDateString('2026-2-3')).toBe(false);
    expect(isValidDateString('')).toBe(false);
  });

  it('marks overdue and due-soon boundaries for unfinished tasks', () => {
    const yesterday = makeTask({ dueDate: '2026-12-25' });
    expect(isOverdue(yesterday)).toBe(true);
    expect(isDueSoon(yesterday)).toBe(false);

    const today = makeTask({ dueDate: '2026-12-26' });
    expect(isOverdue(today)).toBe(false);
    expect(isDueSoon(today)).toBe(true);

    const plusThree = makeTask({ dueDate: '2026-12-29' });
    expect(isOverdue(plusThree)).toBe(false);
    expect(isDueSoon(plusThree)).toBe(true);

    const plusFour = makeTask({ dueDate: '2026-12-30' });
    expect(isOverdue(plusFour)).toBe(false);
    expect(isDueSoon(plusFour)).toBe(false);

    const inProgress = makeTask({ status: 'InProgress', dueDate: '2026-12-25' });
    expect(isOverdue(inProgress)).toBe(true);
    expect(isDueSoon(makeTask({ status: 'InProgress', dueDate: '2026-12-28' }))).toBe(true);

    const noDate = makeTask({ dueDate: null });
    expect(isOverdue(noDate)).toBe(false);
    expect(isDueSoon(noDate)).toBe(false);
  });

  it('never marks Done tasks as overdue or due soon', () => {
    expect(isOverdue(makeTask({ status: 'Done', dueDate: '2026-12-20' }))).toBe(false);
    expect(isDueSoon(makeTask({ status: 'Done', dueDate: '2026-12-27' }))).toBe(false);
  });

  it('handles year boundary for due-soon comparison', () => {
    vi.setSystemTime(new Date(2026, 11, 30, 9, 0, 0));
    const crossYear = makeTask({ dueDate: '2027-01-02' });
    expect(isDueSoon(crossYear)).toBe(true);
    expect(isOverdue(crossYear)).toBe(false);
  });

  it('formats due dates for manager and widget (same year MM-DD, cross year YYYY-MM-DD)', () => {
    expect(formatDueDate('2026-12-30')).toBe('2026-12-30');
    expect(formatDueDateShort('2026-12-30')).toBe('12-30');
    expect(formatDueDateShort('2027-01-02')).toBe('2027-01-02');
  });
});
