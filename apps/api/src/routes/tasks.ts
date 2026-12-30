import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  createTaskRequestSchema,
  taskDtoSchema,
  taskListQuerySchema,
  taskListResponseSchema,
  taskProjectListResponseSchema,
  taskRunListResponseSchema,
  updateTaskRequestSchema,
  updateTaskStatusRequestSchema,
} from '@wintask/shared';
import { toLocalDateString } from '../date.js';
import { db } from '../db/client.js';
import { nowMs, taskRuns, tasks } from '../db/schema.js';
import { HttpError } from '../errors.js';
import { toTaskDto, toTaskRunDto } from '../mappers.js';
import { requestOpenCodeSummary } from '../summaryRequester.js';
import { nextCompletedDate, nextPreviousStatus } from '../taskStatus.js';

const idParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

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
      const { status, q, project, page, pageSize } = request.query;
      const conditions: SQL[] = [];

      if (status && status.length > 0) {
        conditions.push(inArray(tasks.status, status));
      }

      if (project) {
        if (project === 'none') {
          // 无项目：手动任务（project 为 NULL 或空字符串）。
          conditions.push(sql`(${tasks.project} is null or ${tasks.project} = '')`);
        } else {
          conditions.push(eq(tasks.project, project));
        }
      }

      if (q) {
        const escaped = q.replace(/[\\%_]/g, '\\$&');
        const pattern = `%${escaped}%`;
        // SQLite 的 LIKE 默认对 ASCII 大小写不敏感；显式 ESCAPE 保证 %、_、\ 按字面量匹配。
        conditions.push(
          sql`(${tasks.title} like ${pattern} escape '\\' or ${tasks.description} like ${pattern} escape '\\')`,
        );
      }

      const where = conditions.length > 0 ? and(...conditions) : undefined;

      const countRow = db
        .select({ total: sql<number>`count(*)` })
        .from(tasks)
        .where(where)
        .get();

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
        .limit(pageSize)
        .offset((page - 1) * pageSize)
        .all();

      return {
        items: rows.map(toTaskDto),
        total: countRow?.total ?? 0,
        page,
        pageSize,
      };
    },
  );

  server.get(
    '/tasks/projects',
    {
      schema: {
        response: { 200: taskProjectListResponseSchema },
      },
    },
    async () => {
      const rows = db
        .selectDistinct({ project: tasks.project })
        .from(tasks)
        .where(sql`${tasks.project} is not null and trim(${tasks.project}) <> ''`)
        .orderBy(asc(tasks.project))
        .all();
      return {
        items: rows
          .map((row) => row.project)
          .filter((value): value is string => typeof value === 'string' && value.trim().length > 0),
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
      const row = db.select().from(tasks).where(eq(tasks.id, request.params.id)).limit(1).get();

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

      const row = db
        .insert(tasks)
        .values({
          title: body.title,
          description,
          status: body.status,
          priority: body.priority,
          // 新建未显式传起始日期时默认当天；显式传 null 表示清空。
          startDate: body.startDate === undefined ? toLocalDateString() : body.startDate,
          dueDate: body.dueDate ?? null,
          // 所有完成入口统一：新建即已完成时实际完成日期记为当天。
          completedDate: body.status === 'Done' ? toLocalDateString() : null,
          previousStatus: null,
        })
        .returning()
        .get();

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
      const today = toLocalDateString();

      // SQLite 不支持 SELECT ... FOR UPDATE；用 IMMEDIATE 写事务保证读旧值到更新之间不被其他写事务插入。
      const row = db.transaction(
        (tx) => {
          const existing = tx.select().from(tasks).where(eq(tasks.id, id)).limit(1).get();

          if (!existing) {
            throw new HttpError(404, '任务不存在');
          }

          const updated = tx
            .update(tasks)
            .set({
              title: body.title,
              description: body.description?.trim() || null,
              priority: body.priority,
              startDate: body.startDate ?? null,
              dueDate: body.dueDate ?? null,
              status: body.status,
              previousStatus: nextPreviousStatus(
                existing.status,
                existing.previousStatus,
                body.status,
              ),
              // 实际完成日期由状态流转自动维护（只读，不接受客户端传值）。
              completedDate: nextCompletedDate(
                existing.status,
                body.status,
                existing.completedDate,
                today,
              ),
              updatedAt: nowMs,
            })
            .where(eq(tasks.id, id))
            .returning()
            .get();

          if (!updated) {
            throw new HttpError(404, '任务不存在');
          }
          return updated;
        },
        { behavior: 'immediate' },
      );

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
      const today = toLocalDateString();

      const row = db
        .update(tasks)
        .set({
          status,
          // 与 PUT 的 nextPreviousStatus 规则一致；单条 UPDATE + CASE 原子维护，避免先读后写。
          previousStatus: sql`CASE
            WHEN ${status} = 'Done' AND ${tasks.status} <> 'Done' THEN ${tasks.status}
            WHEN ${tasks.status} = 'Done' AND ${status} <> 'Done' THEN NULL
            ELSE ${tasks.previousStatus}
          END`,
          // 实际完成日期：非 Done→Done 记为当天；Done→Done 保留原值；变为非 Done 清空。
          completedDate: sql`CASE
            WHEN ${status} <> 'Done' THEN NULL
            WHEN ${tasks.status} = 'Done' THEN ${tasks.completedDate}
            ELSE ${today}
          END`,
          updatedAt: nowMs,
        })
        .where(eq(tasks.id, id))
        .returning()
        .get();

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
      const row = db
        .delete(tasks)
        .where(eq(tasks.id, request.params.id))
        .returning({ id: tasks.id })
        .get();

      if (!row) {
        throw new HttpError(404, '任务不存在');
      }
      return reply.code(204).send();
    },
  );

  server.post(
    '/tasks/:id/request-summary',
    {
      schema: {
        params: idParamsSchema,
        response: { 202: z.object({ accepted: z.literal(true) }) },
      },
    },
    async (request, reply) => {
      const row = db
        .select()
        .from(tasks)
        .where(eq(tasks.id, request.params.id))
        .limit(1)
        .get();
      if (!row) {
        throw new HttpError(404, '任务不存在');
      }
      if (row.source !== 'opencode' || !row.externalId) {
        throw new HttpError(400, '仅 OpenCode 任务支持请求会话总结');
      }
      // 传入当前任务编号：同会话拆出的任务也能把总结写回自己，而不是固定写回主任务。
      const result = await requestOpenCodeSummary(row.externalId, { taskId: row.id });
      if (!result.ok) {
        throw new HttpError(502, result.error);
      }
      reply.code(202);
      return { accepted: true as const };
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
}
