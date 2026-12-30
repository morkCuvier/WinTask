import type {
  CreateTaskRequest,
  CreateTaskWorklogRequest,
  TaskDto,
  TaskListQuery,
  TaskListResponse,
  TaskProjectListResponse,
  TaskRunListResponse,
  TaskStatus,
  TaskWorklogDto,
  TaskWorklogListResponse,
  UpdateTaskRequest,
  UpdateTaskWorklogRequest,
} from '@wintask/shared';
import { request } from './client';

function buildQueryString(params: TaskListQuery): string {
  const search = new URLSearchParams();

  const rawStatus = params.status;
  const statuses = Array.isArray(rawStatus) ? rawStatus : rawStatus === undefined ? [] : [rawStatus];
  for (const status of statuses) {
    if (typeof status === 'string' && status.length > 0) {
      search.append('status', status);
    }
  }

  if (typeof params.q === 'string' && params.q.length > 0) {
    search.append('q', params.q);
  }
  if (typeof params.project === 'string' && params.project.length > 0) {
    search.append('project', params.project);
  }
  if (params.page !== undefined && params.page !== null && params.page !== '') {
    search.append('page', String(params.page));
  }
  if (params.pageSize !== undefined && params.pageSize !== null && params.pageSize !== '') {
    search.append('pageSize', String(params.pageSize));
  }

  return search.toString();
}

export function getTasks(params: TaskListQuery, signal?: AbortSignal): Promise<TaskListResponse> {
  const query = buildQueryString(params);
  return request<TaskListResponse>(`/api/tasks${query ? `?${query}` : ''}`, {}, signal);
}

export function getTask(id: number): Promise<TaskDto> {
  return request<TaskDto>(`/api/tasks/${id}`);
}

export function getTaskProjects(signal?: AbortSignal): Promise<TaskProjectListResponse> {
  return request<TaskProjectListResponse>('/api/tasks/projects', {}, signal);
}

export function createTask(req: CreateTaskRequest): Promise<TaskDto> {
  return request<TaskDto>('/api/tasks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
}

export function updateTask(id: number, req: UpdateTaskRequest): Promise<TaskDto> {
  return request<TaskDto>(`/api/tasks/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
}

export function updateTaskStatus(id: number, status: TaskStatus): Promise<TaskDto> {
  return request<TaskDto>(`/api/tasks/${id}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status }),
  });
}

export function deleteTask(id: number): Promise<void> {
  return request<void>(`/api/tasks/${id}`, { method: 'DELETE' });
}

export function getTaskRuns(id: number, signal?: AbortSignal): Promise<TaskRunListResponse> {
  return request<TaskRunListResponse>(`/api/tasks/${id}/runs`, {}, signal);
}

export function getTaskWorklogs(
  id: number,
  signal?: AbortSignal,
): Promise<TaskWorklogListResponse> {
  return request<TaskWorklogListResponse>(`/api/tasks/${id}/worklogs`, {}, signal);
}

export function createTaskWorklog(
  id: number,
  req: CreateTaskWorklogRequest,
): Promise<TaskWorklogDto> {
  return request<TaskWorklogDto>(`/api/tasks/${id}/worklogs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
}

export function updateTaskWorklog(
  id: number,
  worklogId: number,
  req: UpdateTaskWorklogRequest,
): Promise<TaskWorklogDto> {
  return request<TaskWorklogDto>(`/api/tasks/${id}/worklogs/${worklogId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
}

export function deleteTaskWorklog(id: number, worklogId: number): Promise<void> {
  return request<void>(`/api/tasks/${id}/worklogs/${worklogId}`, { method: 'DELETE' });
}

export function splitTaskWorklog(id: number, worklogId: number): Promise<TaskDto> {
  return request<TaskDto>(`/api/tasks/${id}/worklogs/${worklogId}/split`, { method: 'POST' });
}

export function requestTaskSummary(id: number): Promise<{ accepted: true }> {
  return request<{ accepted: true }>(`/api/tasks/${id}/request-summary`, { method: 'POST' });
}
