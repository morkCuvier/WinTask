import type {
  TaskDto,
  TaskPriority,
  TaskRunDto,
  TaskRunStatus,
  TaskSource,
  TaskStatus,
  TaskWorklogDto,
  TaskWorklogSource,
} from '@wintask/shared';
import type { TaskRow, TaskRunRow, TaskWorklogRow } from './db/schema.js';
import { parseStringArray } from './worklogs.js';

export function toTaskDto(row: TaskRow): TaskDto {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status as TaskStatus,
    previousStatus: row.previousStatus as TaskDto['previousStatus'],
    priority: row.priority as TaskPriority,
    startDate: row.startDate ?? null,
    dueDate: row.dueDate,
    completedDate: row.completedDate ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    source: row.source as TaskSource,
    project: row.project ?? null,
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

export function toTaskWorklogDto(row: TaskWorklogRow): TaskWorklogDto {
  return {
    id: row.id,
    taskId: row.taskId,
    title: row.title,
    achieved: row.achieved,
    how: row.how,
    files: parseStringArray(row.filesJson),
    tools: parseStringArray(row.toolsJson),
    source: row.source as TaskWorklogSource,
    sessionId: row.sessionId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
