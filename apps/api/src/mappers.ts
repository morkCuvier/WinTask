import type {
  TaskDto,
  TaskPriority,
  TaskRunDto,
  TaskRunStatus,
  TaskSource,
  TaskStatus,
} from '@wintask/shared';
import type { TaskRow, TaskRunRow } from './db/schema.js';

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
    source: row.source as TaskSource,
    activeDetail: row.activeDetail,
  };
}

export function toTaskRunDto(row: TaskRunRow): TaskRunDto {
  return {
    id: row.id,
    taskId: row.taskId,
    status: row.status as TaskRunStatus,
    sessionId: row.sessionId,
    summary: row.summary,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt ? row.endedAt.toISOString() : null,
  };
}
