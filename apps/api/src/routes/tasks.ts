import { and, desc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  createTaskRequestSchema,
  taskDtoSchema,
  taskListQuerySchema,
  taskListResponseSchema,
  updateTaskRequestSchema,
  updateTaskStatusRequestSchema,
  type TaskStatus,
} from '@wintask/shared';
import { db } from '../db/client.js';
import { tasks } from '../db/schema.js';
import { HttpError } from '../errors.js';
import { toTaskDto } from '../mappers.js';

const idParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

type PreviousStatus = 'Todo' | 'InProgress' | null;

/** PUT 全量更新用：与 PATCH 的 SQL CASE 保持同一状态流转规则（详细设计 4.5）。 */
function nextPreviousStatus(
  oldStatus: string,
  oldPreviousStatus: string | null,
  newStatus: TaskStatus,
): PreviousStatus {
  if (oldStatus !== 'Done' && newStatus === 'Done') {
    return oldStatus === 'InProgress' ? 'InProgress' : 'Todo';
  }
  if (oldStatus === 'Done' && newStatus !== 'Done') {
    return null;
  }
  return oldPreviousStatus === 'Todo' || oldPreviousStatus === 'InProgress'
    ? oldPreviousStatus
    : null;
}

export async function taskRoutes(app: FastifyInstance) {
  const server = app.withTypeProvider<ZodTypeProvider>();

  server.get(
    '/tasks',
    {
      schema: {
        querystring: taskListQuerySchema,
        response: { 200: taskListResponseSchema },
      },
    },
    async (request) => {
      const { status, q, page, pageSize } = request.query;
      const conditions: SQL[] = [];

      if (status && status.length > 0) {
        conditions.push(inArray(tasks.status, status));
      }

      if (q) {
        const escaped = q.replace(/[\\%_]/g, '\\$&');
        const pattern = `%${escaped}%`;
        const keywordCondition = or(ilike(tasks.title, pattern), ilike(tasks.description, pattern));
        if (keywordCondition) {
          conditions.push(keywordCondition);
        }
      }

      const where = conditions.length > 0 ? and(...conditions) : undefined;

      const [countRow] = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(tasks)
        .where(where);

      const rows = await db
        .select()
        .from(tasks)
        .where(where)
        .orderBy(
          sql`(${tasks.status} = 'Done')`,
          sql`${tasks.dueDate} asc nulls last`,
          desc(tasks.createdAt),
          desc(tasks.id),
        )
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      return {
        items: rows.map(toTaskDto),
        total: countRow?.total ?? 0,
        page,
        pageSize,
      };
    },
  );

  server.get(
    '/tasks/:id',
    {
      schema: {
        params: idParamsSchema,
        response: { 200: taskDtoSchema },
      },
    },
    async (request) => {
      const [row] = await db
        .select()
        .from(tasks)
        .where(eq(tasks.id, request.params.id))
        .limit(1);

      if (!row) {
        throw new HttpError(404, '任务不存在');
      }
      return toTaskDto(row);
    },
  );

  server.post(
    '/tasks',
    {
      schema: {
        body: createTaskRequestSchema,
        response: { 201: taskDtoSchema },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const description = body.description?.trim() || null;

      const [row] = await db
        .insert(tasks)
        .values({
          title: body.title,
          description,
          status: body.status,
          priority: body.priority,
          dueDate: body.dueDate ?? null,
          previousStatus: null,
        })
        .returning();

      if (!row) {
        throw new HttpError(500, '服务器内部错误');
      }

      reply.code(201).header('Location', `/api/tasks/${row.id}`);
      return toTaskDto(row);
    },
  );

  server.put(
    '/tasks/:id',
    {
      schema: {
        params: idParamsSchema,
        body: updateTaskRequestSchema,
        response: { 200: taskDtoSchema },
      },
    },
    async (request) => {
      const { id } = request.params;
      const body = request.body;

      const row = await db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(tasks)
          .where(eq(tasks.id, id))
          .limit(1)
          .for('update');

        if (!existing) {
          throw new HttpError(404, '任务不存在');
        }

        const [updated] = await tx
          .update(tasks)
          .set({
            title: body.title,
            description: body.description?.trim() || null,
            priority: body.priority,
            dueDate: body.dueDate ?? null,
            status: body.status,
            previousStatus: nextPreviousStatus(
              existing.status,
              existing.previousStatus,
              body.status,
            ),
            updatedAt: sql`now()`,
          })
          .where(eq(tasks.id, id))
          .returning();

        if (!updated) {
          throw new HttpError(404, '任务不存在');
        }
        return updated;
      });

      return toTaskDto(row);
    },
  );

  server.patch(
    '/tasks/:id/status',
    {
      schema: {
        params: idParamsSchema,
        body: updateTaskStatusRequestSchema,
        response: { 200: taskDtoSchema },
      },
    },
    async (request) => {
      const { id } = request.params;
      const { status } = request.body;

      const [row] = await db
        .update(tasks)
        .set({
          status,
          // 与 PUT 的 nextPreviousStatus 规则一致；单条 UPDATE + CASE 原子维护，避免先读后写。
          previousStatus: sql`CASE
            WHEN ${status} = 'Done' AND ${tasks.status} <> 'Done' THEN ${tasks.status}
            WHEN ${tasks.status} = 'Done' AND ${status} <> 'Done' THEN NULL
            ELSE ${tasks.previousStatus}
          END`,
          updatedAt: sql`now()`,
        })
        .where(eq(tasks.id, id))
        .returning();

      if (!row) {
        throw new HttpError(404, '任务不存在');
      }
      return toTaskDto(row);
    },
  );

  server.delete(
    '/tasks/:id',
    {
      schema: {
        params: idParamsSchema,
      },
    },
    async (request, reply) => {
      const [row] = await db
        .delete(tasks)
        .where(eq(tasks.id, request.params.id))
        .returning({ id: tasks.id });

      if (!row) {
        throw new HttpError(404, '任务不存在');
      }
      return reply.code(204).send();
    },
  );
}
