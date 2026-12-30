import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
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
import { db } from '../db/client.js';
import { taskRuns, taskWorklogs, tasks, type TaskRow } from '../db/schema.js';
import { HttpError, problemDetailsBody } from '../errors.js';
import { toTaskDto, toTaskRunDto, toTaskWorklogDto } from '../mappers.js';
import { nextPreviousStatus } from '../taskStatus.js';
import { encodeStringArray, worklogDescription } from '../worklogs.js';

const sessionParamsSchema = z.object({ sessionId: z.string().min(1).max(200) });
const idParamsSchema = z.object({ id: z.coerce.number().int().positive() });

const sessionUpdateBodySchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  status: taskStatusSchema.optional(),
  activeDetail: z.string().trim().max(500).nullable().optional(),
});

const runStartBodySchema = z.object({
  runId: z.string().min(1).max(100),
  title: z.string().trim().min(1).max(200).optional(),
  detail: z.string().trim().max(500).optional(),
});

const runEndBodySchema = z.object({
  runId: z.string().min(1).max(100),
  status: z.enum(['succeeded', 'failed', 'interrupted']),
  summary: z.string().trim().max(2000).nullable().optional(),
  detail: z.string().trim().max(500).nullable().optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
});

const sessionSummaryBodySchema = z.object({
  title: z.string().trim().min(1).max(200),
  achieved: z.string().trim().min(1).max(2000),
  how: z.string().trim().max(2000).optional().default(''),
  files: z.array(z.string().trim().min(1).max(300)).max(30).optional().default([]),
  tools: z.array(z.string().trim().min(1).max(100)).max(30).optional().default([]),
});

const sessionSummaryResponseSchema = z.object({
  task: taskDtoSchema,
  worklog: taskWorklogDtoSchema,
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
  dueDate: z.iso.date().nullable().optional(),
});

const updateBridgeTaskBodySchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  status: taskStatusSchema.optional(),
  priority: z.enum(['Low', 'Medium', 'High']).optional(),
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
      const existing = tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.source, OPENCODE_SOURCE), eq(tasks.externalId, sessionId)))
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
            dueDate: null,
            source: OPENCODE_SOURCE,
            externalId: sessionId,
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
      if (input.status !== undefined && input.status !== existing.status) {
        updates.status = input.status;
        updates.previousStatus = nextPreviousStatus(
          existing.status,
          existing.previousStatus,
          input.status,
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
          let task = tx
            .select()
            .from(tasks)
            .where(and(eq(tasks.source, OPENCODE_SOURCE), eq(tasks.externalId, sessionId)))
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
                source: OPENCODE_SOURCE,
                externalId: sessionId,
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
                  activeDetail: cleanText(body.detail) ?? 'OpenCode 执行中',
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
          let task = tx
            .select()
            .from(tasks)
            .where(and(eq(tasks.source, OPENCODE_SOURCE), eq(tasks.externalId, sessionId)))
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
                source: OPENCODE_SOURCE,
                externalId: sessionId,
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
              activeDetail: cleanText(body.detail),
              ...(body.title !== undefined ? { title: cleanText(body.title) ?? task.title } : {}),
              ...(body.description !== undefined
                ? { description: cleanText(body.description) }
                : {}),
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
          const existing = tx
            .select()
            .from(tasks)
            .where(and(eq(tasks.source, OPENCODE_SOURCE), eq(tasks.externalId, sessionId)))
            .limit(1)
            .get();
          if (!existing) {
            throw new HttpError(404, '任务不存在');
          }
          const now = new Date();
          const how = body.how ?? '';
          const worklog = tx
            .insert(taskWorklogs)
            .values({
              taskId: existing.id,
              title: body.title,
              achieved: body.achieved,
              how,
              filesJson: encodeStringArray(body.files),
              toolsJson: encodeStringArray(body.tools),
              source: 'opencode-summary',
              sessionId,
              createdAt: now,
              updatedAt: now,
            })
            .returning()
            .get();
          if (!worklog) {
            throw new HttpError(500, '服务器内部错误');
          }
          const updated = tx
            .update(tasks)
            .set({
              title: body.title,
              description: worklogDescription(body.achieved, how),
              updatedAt: now,
            })
            .where(eq(tasks.id, existing.id))
            .returning()
            .get();
          if (!updated) {
            throw new HttpError(500, '服务器内部错误');
          }
          return { task: toTaskDto(updated), worklog: toTaskWorklogDto(worklog) };
        },
        { behavior: 'immediate' },
      );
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
          dueDate: body.dueDate ?? null,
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
