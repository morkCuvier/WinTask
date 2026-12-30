import { and, asc, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  taskDtoSchema,
  taskRunListResponseSchema,
  taskSourceSchema,
  taskStatusSchema,
  taskWorklogDtoSchema,
} from '@wintask/shared';
import { env } from '../env.js';
import { toLocalDateString } from '../date.js';
import { db } from '../db/client.js';
import {
  taskRuns,
  taskWorklogs,
  tasks,
  type TaskRow,
  type TaskWorklogRow,
} from '../db/schema.js';
import { HttpError, problemDetailsBody } from '../errors.js';
import { toTaskDto, toTaskRunDto, toTaskWorklogDto } from '../mappers.js';
import { applySessionSummary } from '../summaryStore.js';
import { nextCompletedDate, nextPreviousStatus } from '../taskStatus.js';
import { parseStringArray, worklogDescription } from '../worklogs.js';

const sessionParamsSchema = z.object({ sessionId: z.string().min(1).max(200) });
const idParamsSchema = z.object({ id: z.coerce.number().int().positive() });

const sessionUpdateBodySchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  status: taskStatusSchema.optional(),
  activeDetail: z.string().trim().max(500).nullable().optional(),
  project: z.string().trim().max(100).nullable().optional(),
});

const runStartBodySchema = z.object({
  runId: z.string().min(1).max(100),
  title: z.string().trim().min(1).max(200).optional(),
  detail: z.string().trim().max(500).optional(),
  project: z.string().trim().max(100).nullable().optional(),
});

const runEndBodySchema = z.object({
  runId: z.string().min(1).max(100),
  status: z.enum(['succeeded', 'failed', 'interrupted']),
  summary: z.string().trim().max(2000).nullable().optional(),
  detail: z.string().trim().max(500).nullable().optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  project: z.string().trim().max(100).nullable().optional(),
});

const summaryItemSchema = z.object({
  title: z.string().trim().min(1).max(200),
  achieved: z.string().trim().min(1).max(2000),
  how: z.string().trim().max(2000).optional().default(''),
  files: z.array(z.string().trim().min(1).max(300)).max(30).optional().default([]),
  // 模型参考已有任务/记录清单给出的匹配编号；null/缺省表示未匹配。
  matchTaskId: z.number().int().positive().nullable().optional(),
  matchWorklogId: z.number().int().positive().nullable().optional(),
});

// 同一会话可拆分多个工作项：items 为多任务格式；title/achieved 保留兼容旧版单条格式。
const sessionSummaryBodySchema = z
  .object({
    taskId: z.number().int().positive().optional(),
    // 项目名：用于标题前缀、查重范围与老任务补写。
    project: z.string().trim().max(100).optional(),
    sessionTitle: z.string().trim().max(200).optional(),
    items: z.array(summaryItemSchema).min(1).max(20).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    achieved: z.string().trim().min(1).max(2000).optional(),
    how: z.string().trim().max(2000).optional(),
    files: z.array(z.string().trim().min(1).max(300)).max(30).optional(),
    tools: z.array(z.string().trim().min(1).max(100)).max(30).optional().default([]),
  })
  .superRefine((value, ctx) => {
    if (!value.items && (value.title === undefined || value.achieved === undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: '请提供要写入的工作内容（items 或 title/achieved）',
        path: ['items'],
      });
    }
  });

const summaryResultSchema = z.object({
  taskId: z.number().int().positive(),
  worklogId: z.number().int().positive(),
  action: z.enum(['created', 'updated', 'skipped']),
});

const sessionSummaryResponseSchema = z.object({
  task: taskDtoSchema,
  worklog: taskWorklogDtoSchema,
  tasks: z.array(taskDtoSchema),
  worklogs: z.array(taskWorklogDtoSchema),
  results: z.array(summaryResultSchema),
});

const summaryContextQuerySchema = z.object({
  project: z.string().trim().max(100).optional(),
});

const summaryContextResponseSchema = z.object({
  items: z.array(
    z.object({
      id: z.number().int().positive(),
      title: z.string(),
      description: z.string().nullable(),
      status: taskStatusSchema,
      project: z.string().nullable(),
      worklogs: z.array(
        z.object({
          id: z.number().int().positive(),
          title: z.string(),
          achieved: z.string(),
          how: z.string(),
          files: z.array(z.string()),
        }),
      ),
    }),
  ),
});

const runRefSchema = z.object({
  taskId: z.number().int().positive(),
  runId: z.number().int().positive(),
});

const bridgeTaskListQuerySchema = z.object({
  status: z.preprocess(
    (value) =>
      value === undefined ? undefined : Array.isArray(value) ? value : [value],
    z.array(taskStatusSchema).optional(),
  ),
  q: z.string().trim().max(100).optional(),
  source: taskSourceSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const bridgeTaskListSchema = z.object({ items: z.array(taskDtoSchema) });

const startTaskBodySchema = z.object({
  detail: z.string().trim().max(500).optional(),
});

const completeTaskBodySchema = z.object({
  summary: z.string().trim().max(2000).optional(),
  sessionId: z.string().trim().max(200).optional(),
  source: z.enum(['manual', 'mcp', 'opencode-tool']).optional(),
});

const createBridgeTaskBodySchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullable().optional(),
  status: taskStatusSchema.optional(),
  priority: z.enum(['Low', 'Medium', 'High']).optional(),
  startDate: z.iso.date().nullable().optional(),
  dueDate: z.iso.date().nullable().optional(),
});

const updateBridgeTaskBodySchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  status: taskStatusSchema.optional(),
  priority: z.enum(['Low', 'Medium', 'High']).optional(),
  startDate: z.iso.date().nullable().optional(),
  dueDate: z.iso.date().nullable().optional(),
});

const OPENCODE_SOURCE = 'opencode' as const;
const DEFAULT_OPENCODE_TITLE = 'OpenCode 会话';

function cleanText(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** 把 OpenCode 会话同步为 WinTask 任务：不存在则创建，存在则按需更新标题/状态/实时说明。 */
function upsertOpenCodeSession(sessionId: string, input: z.infer<typeof sessionUpdateBodySchema>): TaskRow {
  return db.transaction(
    (tx) => {
      const now = new Date();
      // 同一会话可关联多条任务：最早一条为自动同步的主任务。
      const existing = tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.source, OPENCODE_SOURCE), eq(tasks.externalId, sessionId)))
        .orderBy(asc(tasks.id))
        .limit(1)
        .get();

      if (!existing) {
        const status = input.status ?? 'Todo';
        const created = tx
          .insert(tasks)
          .values({
            title: cleanText(input.title) ?? DEFAULT_OPENCODE_TITLE,
            description: cleanText(input.description),
            status,
            previousStatus: null,
            priority: 'Medium',
            startDate: toLocalDateString(now),
            dueDate: null,
            completedDate: status === 'Done' ? toLocalDateString(now) : null,
            source: OPENCODE_SOURCE,
            externalId: sessionId,
            project: cleanText(input.project),
            activeDetail: cleanText(input.activeDetail),
            createdAt: now,
            updatedAt: now,
          })
          .returning()
          .get();
        if (!created) {
          throw new HttpError(500, '服务器内部错误');
        }
        return created;
      }

      const updates: Partial<typeof tasks.$inferInsert> = {};
      if (input.title !== undefined) {
        updates.title = cleanText(input.title) ?? existing.title;
      }
      if (input.description !== undefined) {
        updates.description = cleanText(input.description);
      }
      if (input.activeDetail !== undefined) {
        updates.activeDetail = cleanText(input.activeDetail);
      }
      if (input.project !== undefined) {
        const project = cleanText(input.project);
        // 空项目不覆盖已有项目名（避免插件缺少 location 时把项目清掉）。
        if (project) {
          updates.project = project;
        }
      }
      if (input.status !== undefined && input.status !== existing.status) {
        updates.status = input.status;
        updates.previousStatus = nextPreviousStatus(
          existing.status,
          existing.previousStatus,
          input.status,
        );
        updates.completedDate = nextCompletedDate(
          existing.status,
          input.status,
          existing.completedDate,
          toLocalDateString(now),
        );
        // 离开进行中状态且未显式给出说明时，清空实时说明。
        if (input.status !== 'InProgress' && input.activeDetail === undefined) {
          updates.activeDetail = null;
        }
      }
      if (Object.keys(updates).length === 0) {
        return existing;
      }
      updates.updatedAt = now;
      const updated = tx
        .update(tasks)
        .set(updates)
        .where(eq(tasks.id, existing.id))
        .returning()
        .get();
      if (!updated) {
        throw new HttpError(500, '服务器内部错误');
      }
      return updated;
    },
    { behavior: 'immediate' },
  );
}

export async function bridgeRoutes(app: FastifyInstance) {
  const server = app.withTypeProvider<ZodTypeProvider>();

  // 桥接接口仅允许携带本次运行令牌的本地插件调用。
  app.addHook('preHandler', async (request, reply) => {
    if (request.headers.authorization !== `Bearer ${env.BRIDGE_TOKEN}`) {
      return reply
        .code(401)
        .type('application/problem+json')
        .send(problemDetailsBody(401, '未授权'));
    }
    return undefined;
  });

  server.put(
    '/opencode/sessions/:sessionId',
    {
      schema: {
        params: sessionParamsSchema,
        body: sessionUpdateBodySchema,
        response: { 200: taskDtoSchema },
      },
    },
    async (request) => {
      const task = upsertOpenCodeSession(request.params.sessionId, request.body);
      return toTaskDto(task);
    },
  );

  server.post(
    '/opencode/sessions/:sessionId/runs/start',
    {
      schema: {
        params: sessionParamsSchema,
        body: runStartBodySchema,
        response: { 200: runRefSchema },
      },
    },
    async (request) => {
      const { sessionId } = request.params;
      const body = request.body;
      return db.transaction(
        (tx) => {
          const now = new Date();
          const project = cleanText(body.project);
          let task = tx
            .select()
            .from(tasks)
            .where(and(eq(tasks.source, OPENCODE_SOURCE), eq(tasks.externalId, sessionId)))
            .orderBy(asc(tasks.id))
            .limit(1)
            .get();
          if (!task) {
            const created = tx
              .insert(tasks)
              .values({
                title: cleanText(body.title) ?? DEFAULT_OPENCODE_TITLE,
                status: 'InProgress',
                previousStatus: null,
                priority: 'Medium',
                startDate: toLocalDateString(now),
                source: OPENCODE_SOURCE,
                externalId: sessionId,
                project,
                activeDetail: cleanText(body.detail) ?? 'OpenCode 执行中',
                createdAt: now,
                updatedAt: now,
              })
              .returning()
              .get();
            if (!created) {
              throw new HttpError(500, '服务器内部错误');
            }
            task = created;
          } else {
            task =
              tx
                .update(tasks)
                .set({
                  title: cleanText(body.title) ?? task.title,
                  status: 'InProgress',
                  previousStatus: nextPreviousStatus(
                    task.status,
                    task.previousStatus,
                    'InProgress',
                  ),
                  completedDate: nextCompletedDate(
                    task.status,
                    'InProgress',
                    task.completedDate,
                    toLocalDateString(now),
                  ),
                  activeDetail: cleanText(body.detail) ?? 'OpenCode 执行中',
                  ...(project ? { project } : {}),
                  updatedAt: now,
                })
                .where(eq(tasks.id, task.id))
                .returning()
                .get() ?? task;
          }

          let run = tx
            .select()
            .from(taskRuns)
            .where(eq(taskRuns.externalRunId, body.runId))
            .limit(1)
            .get();
          if (!run) {
            // 多个插件实例/重复事件可能带不同 runId 同时开始：复用该任务进行中的记录。
            run = tx
              .select()
              .from(taskRuns)
              .where(and(eq(taskRuns.taskId, task.id), eq(taskRuns.status, 'running')))
              .orderBy(desc(taskRuns.id))
              .limit(1)
              .get();
          }
          if (!run) {
            run = tx
              .insert(taskRuns)
              .values({
                taskId: task.id,
                status: 'running',
                sessionId,
                externalRunId: body.runId,
                startedAt: now,
              })
              .returning()
              .get();
          }
          if (!run) {
            throw new HttpError(500, '服务器内部错误');
          }
          return { taskId: task.id, runId: run.id };
        },
        { behavior: 'immediate' },
      );
    },
  );

  server.post(
    '/opencode/sessions/:sessionId/runs/end',
    {
      schema: {
        params: sessionParamsSchema,
        body: runEndBodySchema,
        response: { 200: runRefSchema },
      },
    },
    async (request) => {
      const { sessionId } = request.params;
      const body = request.body;
      return db.transaction(
        (tx) => {
          const now = new Date();
          const project = cleanText(body.project);
          let task = tx
            .select()
            .from(tasks)
            .where(and(eq(tasks.source, OPENCODE_SOURCE), eq(tasks.externalId, sessionId)))
            .orderBy(asc(tasks.id))
            .limit(1)
            .get();
          if (!task) {
            const created = tx
              .insert(tasks)
              .values({
                title: DEFAULT_OPENCODE_TITLE,
                status: 'Todo',
                previousStatus: null,
                priority: 'Medium',
                startDate: toLocalDateString(now),
                source: OPENCODE_SOURCE,
                externalId: sessionId,
                project,
                createdAt: now,
                updatedAt: now,
              })
              .returning()
              .get();
            if (!created) {
              throw new HttpError(500, '服务器内部错误');
            }
            task = created;
          }

          let run = tx
            .select()
            .from(taskRuns)
            .where(eq(taskRuns.externalRunId, body.runId))
            .limit(1)
            .get();
          if (!run) {
            // 插件重载丢失 runId 时，优先补齐该任务最近一条进行中的执行记录。
            run = tx
              .select()
              .from(taskRuns)
              .where(and(eq(taskRuns.taskId, task.id), eq(taskRuns.status, 'running')))
              .orderBy(desc(taskRuns.id))
              .limit(1)
              .get();
          }
          if (!run) {
            // 重复的结束事件（多插件实例/事件重放）：最近一条记录刚以相同状态结束，直接复用。
            const latest = tx
              .select()
              .from(taskRuns)
              .where(eq(taskRuns.taskId, task.id))
              .orderBy(desc(taskRuns.id))
              .limit(1)
              .get();
            if (
              latest &&
              latest.sessionId === sessionId &&
              latest.status === body.status &&
              latest.endedAt &&
              now.getTime() - latest.endedAt.getTime() <= 10_000
            ) {
              run = latest;
            }
          }

          const summary = cleanText(body.summary);
          let runId: number;
          if (run) {
            tx.update(taskRuns)
              .set({
                status: body.status,
                summary: summary ?? run.summary,
                endedAt: run.endedAt ?? now,
              })
              .where(eq(taskRuns.id, run.id))
              .run();
            runId = run.id;
          } else {
            const inserted = tx
              .insert(taskRuns)
              .values({
                taskId: task.id,
                status: body.status,
                sessionId,
                externalRunId: body.runId,
                summary,
                startedAt: now,
                endedAt: now,
              })
              .returning()
              .get();
            if (!inserted) {
              throw new HttpError(500, '服务器内部错误');
            }
            runId = inserted.id;
          }

          const nextStatus = body.status === 'succeeded' ? 'Done' : 'Todo';
          const updated = tx
            .update(tasks)
            .set({
              status: nextStatus,
              previousStatus: nextPreviousStatus(task.status, task.previousStatus, nextStatus),
              completedDate: nextCompletedDate(
                task.status,
                nextStatus,
                task.completedDate,
                toLocalDateString(now),
              ),
              activeDetail: cleanText(body.detail),
              ...(body.title !== undefined ? { title: cleanText(body.title) ?? task.title } : {}),
              ...(body.description !== undefined
                ? { description: cleanText(body.description) }
                : {}),
              ...(project ? { project } : {}),
              updatedAt: now,
            })
            .where(eq(tasks.id, task.id))
            .returning()
            .get();
          if (!updated) {
            throw new HttpError(500, '服务器内部错误');
          }
          return { taskId: updated.id, runId };
        },
        { behavior: 'immediate' },
      );
    },
  );

  server.post(
    '/opencode/sessions/:sessionId/summary',
    {
      schema: {
        params: sessionParamsSchema,
        body: sessionSummaryBodySchema,
        response: { 200: sessionSummaryResponseSchema },
      },
    },
    async (request) => {
      const { sessionId } = request.params;
      const body = request.body;
      return db.transaction(
        (tx) => {
          const items =
            body.items && body.items.length > 0
              ? body.items.map((item) => ({
                  title: item.title,
                  achieved: item.achieved,
                  how: item.how ?? '',
                  files: item.files ?? [],
                  matchTaskId: item.matchTaskId ?? undefined,
                  matchWorklogId: item.matchWorklogId ?? undefined,
                }))
              : [
                  {
                    title: body.title as string,
                    achieved: body.achieved as string,
                    how: body.how ?? '',
                    files: body.files ?? [],
                  },
                ];
          const applied = applySessionSummary(tx, {
            sessionId,
            sessionTitle: body.sessionTitle,
            project: body.project,
            taskId: body.taskId,
            items,
            tools: body.tools,
          });
          return {
            task: toTaskDto(applied.task),
            worklog: toTaskWorklogDto(applied.worklog),
            tasks: applied.tasks.map(toTaskDto),
            worklogs: applied.worklogs.map(toTaskWorklogDto),
            results: applied.results,
          };
        },
        { behavior: 'immediate' },
      );
    },
  );

  server.get(
    '/opencode/sessions/:sessionId/summary-context',
    {
      schema: {
        params: sessionParamsSchema,
        querystring: summaryContextQuerySchema,
        response: { 200: summaryContextResponseSchema },
      },
    },
    async (request) => {
      const { sessionId } = request.params;
      const project = cleanText(request.query.project);
      const scope = project
        ? or(eq(tasks.project, project), eq(tasks.externalId, sessionId))
        : eq(tasks.externalId, sessionId);
      const rows = db
        .select()
        .from(tasks)
        .where(and(eq(tasks.source, OPENCODE_SOURCE), scope))
        .orderBy(desc(tasks.updatedAt), desc(tasks.id))
        .limit(30)
        .all();
      if (rows.length === 0) {
        return { items: [] };
      }
      const logs = db
        .select()
        .from(taskWorklogs)
        .where(
          inArray(
            taskWorklogs.taskId,
            rows.map((task) => task.id),
          ),
        )
        .orderBy(desc(taskWorklogs.createdAt), desc(taskWorklogs.id))
        .all();
      const grouped = new Map<number, TaskWorklogRow[]>();
      for (const log of logs) {
        const list = grouped.get(log.taskId) ?? [];
        if (list.length < 10) {
          list.push(log);
          grouped.set(log.taskId, list);
        }
      }
      return {
        items: rows.map((task) => ({
          id: task.id,
          title: task.title,
          description: task.description,
          status: task.status as 'Todo' | 'InProgress' | 'Done',
          project: task.project,
          worklogs: (grouped.get(task.id) ?? []).map((log) => ({
            id: log.id,
            title: log.title,
            achieved: log.achieved,
            how: log.how,
            files: parseStringArray(log.filesJson),
          })),
        })),
      };
    },
  );

  server.get(
    '/tasks',
    {
      schema: {
        querystring: bridgeTaskListQuerySchema,
        response: { 200: bridgeTaskListSchema },
      },
    },
    async (request) => {
      const { status, q, source, limit } = request.query;
      const conditions: SQL[] = [];
      if (status && status.length > 0) {
        conditions.push(inArray(tasks.status, status));
      }
      if (source) {
        conditions.push(eq(tasks.source, source));
      }
      if (q) {
        const escaped = q.replace(/[\\%_]/g, '\\$&');
        const pattern = `%${escaped}%`;
        conditions.push(
          sql`(${tasks.title} like ${pattern} escape '\\' or ${tasks.description} like ${pattern} escape '\\')`,
        );
      }
      const where = conditions.length > 0 ? and(...conditions) : undefined;
      const rows = db
        .select()
        .from(tasks)
        .where(where)
        .orderBy(
          sql`${tasks.status} = 'Done'`,
          sql`${tasks.dueDate} is null`,
          asc(tasks.dueDate),
          desc(tasks.createdAt),
          desc(tasks.id),
        )
        .limit(limit)
        .all();
      return { items: rows.map(toTaskDto) };
    },
  );

  server.post(
    '/tasks',
    {
      schema: {
        body: createBridgeTaskBodySchema,
        response: { 200: taskDtoSchema },
      },
    },
    async (request) => {
      const body = request.body;
      const now = new Date();
      const created = db
        .insert(tasks)
        .values({
          title: body.title,
          description: cleanText(body.description),
          status: body.status ?? 'Todo',
          previousStatus: null,
          priority: body.priority ?? 'Medium',
          startDate: body.startDate === undefined ? toLocalDateString(now) : body.startDate,
          dueDate: body.dueDate ?? null,
          completedDate: (body.status ?? 'Todo') === 'Done' ? toLocalDateString(now) : null,
          source: 'manual',
          activeDetail: null,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
      if (!created) {
        throw new HttpError(500, '服务器内部错误');
      }
      return toTaskDto(created);
    },
  );

  server.patch(
    '/tasks/:id',
    {
      schema: {
        params: idParamsSchema,
        body: updateBridgeTaskBodySchema,
        response: { 200: taskDtoSchema },
      },
    },
    async (request) => {
      const updated = db.transaction(
        (tx) => {
          const existing = tx
            .select()
            .from(tasks)
            .where(eq(tasks.id, request.params.id))
            .limit(1)
            .get();
          if (!existing) {
            throw new HttpError(404, '任务不存在');
          }
          const body = request.body;
          const updates: Partial<typeof tasks.$inferInsert> = {};
          if (body.title !== undefined) {
            updates.title = body.title;
          }
          if (body.description !== undefined) {
            updates.description = cleanText(body.description);
          }
          if (body.priority !== undefined) {
            updates.priority = body.priority;
          }
          if (body.startDate !== undefined) {
            updates.startDate = body.startDate;
          }
          if (body.dueDate !== undefined) {
            updates.dueDate = body.dueDate;
          }
          if (body.status !== undefined && body.status !== existing.status) {
            updates.status = body.status;
            updates.previousStatus = nextPreviousStatus(
              existing.status,
              existing.previousStatus,
              body.status,
            );
            updates.completedDate = nextCompletedDate(
              existing.status,
              body.status,
              existing.completedDate,
              toLocalDateString(),
            );
            if (body.status !== 'InProgress') {
              updates.activeDetail = null;
            }
          }
          if (Object.keys(updates).length === 0) {
            return existing;
          }
          updates.updatedAt = new Date();
          return tx
            .update(tasks)
            .set(updates)
            .where(eq(tasks.id, existing.id))
            .returning()
            .get();
        },
        { behavior: 'immediate' },
      );
      if (!updated) {
        throw new HttpError(404, '任务不存在');
      }
      return toTaskDto(updated);
    },
  );

  server.get(
    '/tasks/:id/runs',
    {
      schema: {
        params: idParamsSchema,
        response: { 200: taskRunListResponseSchema },
      },
    },
    async (request) => {
      const existing = db
        .select({ id: tasks.id })
        .from(tasks)
        .where(eq(tasks.id, request.params.id))
        .limit(1)
        .get();
      if (!existing) {
        throw new HttpError(404, '任务不存在');
      }
      const rows = db
        .select()
        .from(taskRuns)
        .where(eq(taskRuns.taskId, request.params.id))
        .orderBy(desc(taskRuns.startedAt), desc(taskRuns.id))
        .all();
      return { items: rows.map(toTaskRunDto) };
    },
  );

  server.post(
    '/tasks/:id/start',
    {
      schema: {
        params: idParamsSchema,
        body: startTaskBodySchema,
        response: { 200: taskDtoSchema },
      },
    },
    async (request) => {
      const updated = db.transaction(
        (tx) => {
          const existing = tx
            .select()
            .from(tasks)
            .where(eq(tasks.id, request.params.id))
            .limit(1)
            .get();
          if (!existing) {
            throw new HttpError(404, '任务不存在');
          }
          return tx
            .update(tasks)
            .set({
              status: 'InProgress',
              previousStatus: nextPreviousStatus(
                existing.status,
                existing.previousStatus,
                'InProgress',
              ),
              completedDate: nextCompletedDate(
                existing.status,
                'InProgress',
                existing.completedDate,
                toLocalDateString(),
              ),
              activeDetail: cleanText(request.body.detail) ?? 'OpenCode 处理中',
              updatedAt: new Date(),
            })
            .where(eq(tasks.id, existing.id))
            .returning()
            .get();
        },
        { behavior: 'immediate' },
      );
      if (!updated) {
        throw new HttpError(404, '任务不存在');
      }
      return toTaskDto(updated);
    },
  );

  server.post(
    '/tasks/:id/complete',
    {
      schema: {
        params: idParamsSchema,
        body: completeTaskBodySchema,
        response: { 200: taskDtoSchema },
      },
    },
    async (request) => {
      const updated = db.transaction(
        (tx) => {
          const existing = tx
            .select()
            .from(tasks)
            .where(eq(tasks.id, request.params.id))
            .limit(1)
            .get();
          if (!existing) {
            throw new HttpError(404, '任务不存在');
          }
          if (existing.status === 'Done') {
            return existing;
          }
          const now = new Date();
          const summaryText = cleanText(request.body.summary);
          const next = tx
            .update(tasks)
            .set({
              status: 'Done',
              previousStatus: nextPreviousStatus(
                existing.status,
                existing.previousStatus,
                'Done',
              ),
              completedDate: nextCompletedDate(
                existing.status,
                'Done',
                existing.completedDate,
                toLocalDateString(now),
              ),
              activeDetail: null,
              ...(summaryText ? { description: worklogDescription(summaryText, '') } : {}),
              updatedAt: now,
            })
            .where(eq(tasks.id, existing.id))
            .returning()
            .get();
          if (!next) {
            throw new HttpError(500, '服务器内部错误');
          }
          tx.insert(taskRuns)
            .values({
              taskId: existing.id,
              status: 'succeeded',
              sessionId: cleanText(request.body.sessionId),
              summary: summaryText,
              startedAt: existing.status === 'InProgress' ? existing.updatedAt : now,
              endedAt: now,
            })
            .run();
          if (summaryText) {
            tx.insert(taskWorklogs)
              .values({
                taskId: existing.id,
                title: existing.title.slice(0, 200),
                achieved: summaryText,
                how: '',
                filesJson: '[]',
                toolsJson: '[]',
                source: request.body.source ?? 'manual',
                sessionId: cleanText(request.body.sessionId),
                createdAt: now,
                updatedAt: now,
              })
              .run();
          }
          return next;
        },
        { behavior: 'immediate' },
      );
      return toTaskDto(updated);
    },
  );
}
