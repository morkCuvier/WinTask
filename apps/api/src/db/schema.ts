import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// SQLite 没有 now()；用毫秒时间戳保持与原有 timestamptz 相同的毫秒精度与严格递增。
export const nowMs = sql`(cast(unixepoch('subsec') * 1000 as integer))`;

export const tasks = sqliteTable(
  'tasks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    title: text('title').notNull(),
    description: text('description'),
    status: text('status').notNull().default('Todo'),
    previousStatus: text('previous_status'),
    priority: text('priority').notNull().default('Medium'),
    // 起始日期（YYYY-MM-DD，本地日期）；老数据在迁移中按 created_at 回填。
    startDate: text('start_date'),
    // 预计截止日期（YYYY-MM-DD）。
    dueDate: text('due_date'),
    // 实际完成日期（YYYY-MM-DD）：状态变为 Done 时自动写当天，取消完成清空。
    completedDate: text('completed_date'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(nowMs),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(nowMs),
    // 任务来源：manual（WinTask 手动创建）或 opencode（由 OpenCode 插件桥接创建/同步）。
    source: text('source').notNull().default('manual'),
    // OpenCode 会话标识；仅 source='opencode' 时有值。同一会话可关联多条任务（最早一条为主任务）。
    externalId: text('external_id'),
    // OpenCode 项目名（目录 basename）；手动任务为 NULL。用于标题展示与项目筛选。
    project: text('project'),
    // 进行中任务的实时状态说明（例如 OpenCode 当前工具/等待确认）。
    activeDetail: text('active_detail'),
  },
  (t) => [
    index('ix_tasks_status').on(t.status),
    index('ix_tasks_start_date').on(t.startDate),
    index('ix_tasks_due_date').on(t.dueDate),
    index('ix_tasks_source_external_id').on(t.source, t.externalId),
    index('ix_tasks_project').on(t.project),
    check('ck_tasks_title_not_blank', sql`trim(${t.title}) <> ''`),
    check('ck_tasks_title_length', sql`length(${t.title}) <= 200`),
    check(
      'ck_tasks_description_length',
      sql`${t.description} is null or length(${t.description}) <= 2000`,
    ),
    check('ck_tasks_status', sql`${t.status} in ('Todo','InProgress','Done')`),
    check('ck_tasks_previous_status', sql`${t.previousStatus} in ('Todo','InProgress')`),
    check('ck_tasks_previous_status_only_done', sql`${t.status} = 'Done' or ${t.previousStatus} is null`),
    check('ck_tasks_priority', sql`${t.priority} in ('Low','Medium','High')`),
    check('ck_tasks_source', sql`${t.source} in ('manual','opencode')`),
    check('ck_tasks_project_length', sql`${t.project} is null or length(${t.project}) <= 100`),
    check('ck_tasks_active_detail_length', sql`${t.activeDetail} is null or length(${t.activeDetail}) <= 500`),
  ],
);

export const taskRuns = sqliteTable(
  'task_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    status: text('status').notNull(),
    sessionId: text('session_id'),
    // 插件为每次执行生成的幂等标识；手工任务或补偿记录可为 NULL。
    externalRunId: text('external_run_id').unique(),
    summary: text('summary'),
    startedAt: integer('started_at', { mode: 'timestamp_ms' }).notNull().default(nowMs),
    endedAt: integer('ended_at', { mode: 'timestamp_ms' }),
  },
  (t) => [
    index('ix_task_runs_task_id').on(t.taskId),
    check('ck_task_runs_status', sql`${t.status} in ('running','succeeded','failed','interrupted')`),
    check('ck_task_runs_summary_length', sql`${t.summary} is null or length(${t.summary}) <= 2000`),
  ],
);

export const taskWorklogs = sqliteTable(
  'task_worklogs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    achieved: text('achieved').notNull(),
    how: text('how').notNull().default(''),
    // SQLite 以 JSON 字符串保存字符串数组，DTO 层解析为 string[]。
    filesJson: text('files_json').notNull().default('[]'),
    toolsJson: text('tools_json').notNull().default('[]'),
    source: text('source').notNull().default('manual'),
    sessionId: text('session_id'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(nowMs),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(nowMs),
  },
  (t) => [
    index('ix_task_worklogs_task_id').on(t.taskId),
    check(
      'ck_task_worklogs_source',
      sql`${t.source} in ('opencode-summary','manual','mcp','opencode-tool')`,
    ),
    check('ck_task_worklogs_title_length', sql`length(${t.title}) <= 200`),
    check('ck_task_worklogs_achieved_length', sql`length(${t.achieved}) <= 2000`),
    check('ck_task_worklogs_how_length', sql`length(${t.how}) <= 2000`),
  ],
);

export type TaskRow = typeof tasks.$inferSelect;
export type TaskRunRow = typeof taskRuns.$inferSelect;
export type TaskWorklogRow = typeof taskWorklogs.$inferSelect;
