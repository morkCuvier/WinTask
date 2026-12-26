import type { TaskDto, TaskPriority, TaskStatus } from '@wintask/shared';
import type { TaskRow } from './db/schema.js';

export function toTaskDto(row: TaskRow): TaskDto {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status as TaskStatus,
    previousStatus: row.previousStatus as TaskDto['previousStatus'],
    priority: row.priority as TaskPriority,
    dueDate: row.dueDate,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
