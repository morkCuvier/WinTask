import { desc, eq, and } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  createTaskWorklogRequestSchema,
  taskDtoSchema,
  taskWorklogDtoSchema,
  taskWorklogListResponseSchema,
  updateTaskWorklogRequestSchema,
} from '@wintask/shared';
import { toLocalDateString } from '../date.js';
import { db } from '../db/client.js';
import { taskWorklogs, tasks } from '../db/schema.js';
import { HttpError } from '../errors.js';
import { toTaskDto, toTaskWorklogDto } from '../mappers.js';
import { composeTaskTitle } from '../titles.js';
import { encodeStringArray, worklogDescription } from '../worklogs.js';

const taskParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const worklogParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  worklogId: z.coerce.number().int().positive(),
});

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** 任务描述始终等于最新一条工作内容记录摘要；无记录时清空。 */
function refreshTaskDescription(tx: Tx, taskId: number, now: Date): void {
  const latest = tx
    .select()
    .from(taskWorklogs)
    .where(eq(taskWorklogs.taskId, taskId))
    .orderBy(desc(taskWorklogs.createdAt), desc(taskWorklogs.id))
    .limit(1)
    .get();
  tx.update(tasks)
    .set({
      description: latest ? worklogDescription(latest.achieved, latest.how) : null,
      updatedAt: now,
    })
    .where(eq(tasks.id, taskId))
    .run();
}

export async function worklogRoutes(app: FastifyInstance) {
  const server = app.withTypeProvider<ZodTypeProvider>();

  server.get(
    '/tasks/:id/worklogs',
    {
      schema: {
        params: taskParamsSchema,
        response: { 200: taskWorklogListResponseSchema },
      },
    },
    async (request) => {
      const task = db
        .select({ id: tasks.id })
        .from(tasks)
        .where(eq(tasks.id, request.params.id))
        .limit(1)
        .get();
      if (!task) {
        throw new HttpError(404, '任务不存在');
      }
      const rows = db
        .select()
        .from(taskWorklogs)
        .where(eq(taskWorklogs.taskId, request.params.id))
        .orderBy(desc(taskWorklogs.createdAt), desc(taskWorklogs.id))
        .all();
      return { items: rows.map(toTaskWorklogDto) };
    },
  );

  server.post(
    '/tasks/:id/worklogs',
    {
      schema: {
        params: taskParamsSchema,
        body: createTaskWorklogRequestSchema,
        response: { 201: taskWorklogDtoSchema },
      },
    },
    async (request, reply) => {
      const task = db
        .select({ id: tasks.id })
        .from(tasks)
        .where(eq(tasks.id, request.params.id))
        .limit(1)
        .get();
      if (!task) {
        throw new HttpError(404, '任务不存在');
      }
      const body = request.body;
      const now = new Date();
      const created = db.transaction(
        (tx) => {
          const inserted = tx
            .insert(taskWorklogs)
            .values({
              taskId: task.id,
              title: body.title,
              achieved: body.achieved,
              how: body.how ?? '',
              filesJson: encodeStringArray(body.files),
              toolsJson: '[]',
              source: 'manual',
              sessionId: null,
              createdAt: now,
              updatedAt: now,
            })
            .returning()
            .get();
          if (!inserted) {
            throw new HttpError(500, '服务器内部错误');
          }
          refreshTaskDescription(tx, task.id, now);
          return inserted;
        },
        { behavior: 'immediate' },
      );
      reply.code(201).header('Location', `/api/tasks/${task.id}/worklogs/${created.id}`);
      return toTaskWorklogDto(created);
    },
  );

  server.patch(
    '/tasks/:id/worklogs/:worklogId',
    {
      schema: {
        params: worklogParamsSchema,
        body: updateTaskWorklogRequestSchema,
        response: { 200: taskWorklogDtoSchema },
      },
    },
    async (request) => {
      const { id, worklogId } = request.params;
      const body = request.body;
      const updated = db.transaction(
        (tx) => {
          const existing = tx
            .select()
            .from(taskWorklogs)
            .where(and(eq(taskWorklogs.id, worklogId), eq(taskWorklogs.taskId, id)))
            .limit(1)
            .get();
          if (!existing) {
            throw new HttpError(404, '记录不存在');
          }
          const updates: Partial<typeof taskWorklogs.$inferInsert> = {};
          if (body.title !== undefined) {
            updates.title = body.title;
          }
          if (body.achieved !== undefined) {
            updates.achieved = body.achieved;
          }
          if (body.how !== undefined) {
            updates.how = body.how;
          }
          if (body.files !== undefined) {
            updates.filesJson = encodeStringArray(body.files);
          }
          const now = new Date();
          updates.updatedAt = now;
          const next = tx
            .update(taskWorklogs)
            .set(updates)
            .where(eq(taskWorklogs.id, existing.id))
            .returning()
            .get();
          if (!next) {
            throw new HttpError(500, '服务器内部错误');
          }
          refreshTaskDescription(tx, id, now);
          return next;
        },
        { behavior: 'immediate' },
      );
      return toTaskWorklogDto(updated);
    },
  );

  server.delete(
    '/tasks/:id/worklogs/:worklogId',
    {
      schema: {
        params: worklogParamsSchema,
      },
    },
    async (request, reply) => {
      const { id, worklogId } = request.params;
      db.transaction(
        (tx) => {
          const existing = tx
            .select()
            .from(taskWorklogs)
            .where(and(eq(taskWorklogs.id, worklogId), eq(taskWorklogs.taskId, id)))
            .limit(1)
            .get();
          if (!existing) {
            throw new HttpError(404, '记录不存在');
          }
          tx.delete(taskWorklogs).where(eq(taskWorklogs.id, existing.id)).run();
          refreshTaskDescription(tx, id, new Date());
        },
        { behavior: 'immediate' },
      );
      return reply.code(204).send();
    },
  );

  server.post(
    '/tasks/:id/worklogs/:worklogId/split',
    {
      schema: {
        params: worklogParamsSchema,
        response: { 201: taskDtoSchema },
      },
    },
    async (request, reply) => {
      const { id, worklogId } = request.params;
      const created = db.transaction(
        (tx) => {
          const task = tx.select().from(tasks).where(eq(tasks.id, id)).limit(1).get();
          if (!task) {
            throw new HttpError(404, '任务不存在');
          }
          const worklog = tx
            .select()
            .from(taskWorklogs)
            .where(and(eq(taskWorklogs.id, worklogId), eq(taskWorklogs.taskId, id)))
            .limit(1)
            .get();
          if (!worklog) {
            throw new HttpError(404, '记录不存在');
          }
          const now = new Date();
          // 拆分出的新任务继承来源、会话关联、状态与优先级，便于同会话继续总结或定位。
          const newTask = tx
            .insert(tasks)
            .values({
              title: composeTaskTitle(task.project, worklog.title),
              description: worklogDescription(worklog.achieved, worklog.how),
              status: task.status,
              previousStatus: null,
              priority: task.priority,
              startDate: toLocalDateString(now),
              dueDate: null,
              source: task.source,
              externalId: task.externalId,
              project: task.project,
              activeDetail: null,
              createdAt: now,
              updatedAt: now,
            })
            .returning()
            .get();
          if (!newTask) {
            throw new HttpError(500, '服务器内部错误');
          }
          // 移动该工作内容记录到新任务，两条任务的描述都按各自最新记录重新同步。
          tx.update(taskWorklogs)
            .set({ taskId: newTask.id, updatedAt: now })
            .where(eq(taskWorklogs.id, worklog.id))
            .run();
          refreshTaskDescription(tx, id, now);
          refreshTaskDescription(tx, newTask.id, now);
          return tx.select().from(tasks).where(eq(tasks.id, newTask.id)).limit(1).get() ?? newTask;
        },
        { behavior: 'immediate' },
      );
      reply.code(201).header('Location', `/api/tasks/${created.id}`);
      return toTaskDto(created);
    },
  );
}
