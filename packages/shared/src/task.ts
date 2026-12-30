import { z } from 'zod';

export const TASK_STATUSES = ['Todo', 'InProgress', 'Done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const taskStatusSchema = z.enum(['Todo', 'InProgress', 'Done']);

export const TASK_SOURCES = ['manual', 'opencode'] as const;
export type TaskSource = (typeof TASK_SOURCES)[number];
export const taskSourceSchema = z.enum(['manual', 'opencode']);

export const TASK_RUN_STATUSES = ['running', 'succeeded', 'failed', 'interrupted'] as const;
export type TaskRunStatus = (typeof TASK_RUN_STATUSES)[number];
export const taskRunStatusSchema = z.enum(['running', 'succeeded', 'failed', 'interrupted']);

export const TASK_WORKLOG_SOURCES = ['opencode-summary', 'manual', 'mcp', 'opencode-tool'] as const;
export type TaskWorklogSource = (typeof TASK_WORKLOG_SOURCES)[number];
export const taskWorklogSourceSchema = z.enum(TASK_WORKLOG_SOURCES);

export const worklogFilesSchema = z
  .array(z.string().trim().min(1).max(300))
  .max(30)
  .default([]);

export const taskWorklogDtoSchema = z.object({
  id: z.number().int().positive(),
  taskId: z.number().int().positive(),
  title: z.string(),
  achieved: z.string(),
  how: z.string(),
  files: z.array(z.string()),
  tools: z.array(z.string()),
  source: taskWorklogSourceSchema,
  sessionId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TaskWorklogDto = z.infer<typeof taskWorklogDtoSchema>;

export const taskWorklogListResponseSchema = z.object({
  items: z.array(taskWorklogDtoSchema),
});
export type TaskWorklogListResponse = z.infer<typeof taskWorklogListResponseSchema>;

export const createTaskWorklogRequestSchema = z.object({
  title: z.string().trim().min(1, '记录标题不能为空').max(200, '记录标题不能超过 200 字'),
  achieved: z.string().trim().min(1, '请填写实现了什么').max(2000, '实现内容不能超过 2000 字'),
  how: z.string().trim().max(2000, '实现方式不能超过 2000 字').optional().default(''),
  files: worklogFilesSchema.optional().default([]),
});
export type CreateTaskWorklogRequest = z.input<typeof createTaskWorklogRequestSchema>;

export const updateTaskWorklogRequestSchema = z.object({
  title: z.string().trim().min(1, '记录标题不能为空').max(200, '记录标题不能超过 200 字').optional(),
  achieved: z.string().trim().min(1, '请填写实现了什么').max(2000, '实现内容不能超过 2000 字').optional(),
  how: z.string().trim().max(2000, '实现方式不能超过 2000 字').optional(),
  files: worklogFilesSchema.optional(),
});
export type UpdateTaskWorklogRequest = z.input<typeof updateTaskWorklogRequestSchema>;

export const TASK_PRIORITIES = ['Low', 'Medium', 'High'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export const taskPrioritySchema = z.enum(['Low', 'Medium', 'High']);

export const previousStatusSchema = z.enum(['Todo', 'InProgress']).nullable();

const dueDateValueSchema = z.iso.date();

/** 响应 DTO（唯一形状，前后端共用） */
export const taskDtoSchema = z.object({
  id: z.number().int().positive(),
  title: z.string(),
  description: z.string().nullable(),
  status: taskStatusSchema,
  previousStatus: previousStatusSchema,
  priority: taskPrioritySchema,
  startDate: dueDateValueSchema.nullable(),
  // 预计截止日期（用户计划/编辑的截止日期）。
  dueDate: dueDateValueSchema.nullable(),
  // 实际完成日期（YYYY-MM-DD，本地日期）：仅由状态变为 Done 时自动写入当天，取消完成清空；只读。
  completedDate: dueDateValueSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  source: taskSourceSchema,
  // OpenCode 项目名（目录 basename），用于标题展示与项目筛选；手动任务为 null。
  project: z.string().nullable(),
  activeDetail: z.string().nullable(),
});
export type TaskDto = z.infer<typeof taskDtoSchema>;

/** 一次执行记录（OpenCode 会话执行或通过工具完成的任务） */
export const taskRunDtoSchema = z.object({
  id: z.number().int().positive(),
  taskId: z.number().int().positive(),
  status: taskRunStatusSchema,
  sessionId: z.string().nullable(),
  summary: z.string().nullable(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
});
export type TaskRunDto = z.infer<typeof taskRunDtoSchema>;

export const taskRunListResponseSchema = z.object({
  items: z.array(taskRunDtoSchema),
});
export type TaskRunListResponse = z.infer<typeof taskRunListResponseSchema>;

const titleSchema = z.string().trim().min(1, '标题不能为空').max(200, '标题不能超过 200 字');
const descriptionSchema = z.string().trim().max(2000, '描述不能超过 2000 字').nullable().optional();
const dueDateSchema = dueDateValueSchema.nullable().optional();

export const createTaskRequestSchema = z.object({
  title: titleSchema,
  description: descriptionSchema,
  status: taskStatusSchema.default('Todo'),
  priority: taskPrioritySchema.default('Medium'),
  startDate: dueDateSchema,
  dueDate: dueDateSchema,
});
export type CreateTaskRequest = z.input<typeof createTaskRequestSchema>;

export const updateTaskRequestSchema = z.object({
  title: titleSchema,
  description: descriptionSchema,
  status: taskStatusSchema,
  priority: taskPrioritySchema,
  startDate: dueDateSchema,
  dueDate: dueDateSchema,
});
export type UpdateTaskRequest = z.input<typeof updateTaskRequestSchema>;

export const updateTaskStatusRequestSchema = z.object({ status: taskStatusSchema });
export type UpdateTaskStatusRequest = z.infer<typeof updateTaskStatusRequestSchema>;

/** GET /api/tasks 查询参数：status 可重复传（单值也合法），page/pageSize 做类型转换 */
export const taskListQuerySchema = z.object({
  status: z.preprocess(
    (v) => (v === undefined ? undefined : Array.isArray(v) ? v : [v]),
    z.array(taskStatusSchema).optional(),
  ),
  q: z.string().trim().max(100, '搜索关键词不能超过 100 字').optional(),
  // 项目筛选：具体项目名精确匹配；none 表示无项目（手动任务）；不传表示全部。
  project: z.string().trim().max(100, '项目名不能超过 100 字').optional(),
  page: z.coerce.number().int().min(1, '分页参数不合法').default(1),
  pageSize: z.coerce.number().int().min(1, '分页参数不合法').max(100, '分页参数不合法').default(20),
});
export type TaskListQuery = z.input<typeof taskListQuerySchema>;

export const taskListResponseSchema = z.object({
  items: z.array(taskDtoSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(100),
});
export type TaskListResponse = z.infer<typeof taskListResponseSchema>;

/** GET /api/tasks/projects：任务中出现过的项目名（去重升序）。 */
export const taskProjectListResponseSchema = z.object({
  items: z.array(z.string()),
});
export type TaskProjectListResponse = z.infer<typeof taskProjectListResponseSchema>;

export const healthResponseSchema = z.object({
  service: z.literal('wintask-api'),
  status: z.literal('ok'),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;
