import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { buildApp } from '../src/server.js';
import { toLocalDateString } from '../src/date.js';
import { closeDb, db } from '../src/db/client.js';
import { tasks } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrate.js';

const AUTH = { authorization: 'Bearer test-bridge-token' };

describe('task worklogs API', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    await runMigrations();
    app = await buildApp();
  });

  beforeEach(() => {
    db.run(sql`DELETE FROM task_worklogs`);
    db.run(sql`DELETE FROM task_runs`);
    db.run(sql`DELETE FROM tasks`);
    db.run(sql`DELETE FROM sqlite_sequence WHERE name IN ('tasks', 'task_runs', 'task_worklogs')`);
  });

  afterAll(async () => {
    await app.close();
    await closeDb();
  });

  it('supports creating, listing, editing and deleting manual worklogs and keeps task description in sync', async () => {
    const taskRes = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      payload: { title: '整理需求文档' },
    });
    expect(taskRes.statusCode).toBe(201);
    const taskId = taskRes.json().id as number;

    const created = await app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/worklogs`,
      payload: {
        title: '完成需求整理',
        achieved: '整理了功能范围与验收标准',
        how: '访谈后输出文档并评审',
        files: ['docs/requirements.md'],
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      taskId,
      title: '完成需求整理',
      achieved: '整理了功能范围与验收标准',
      how: '访谈后输出文档并评审',
      files: ['docs/requirements.md'],
      tools: [],
      source: 'manual',
      sessionId: null,
    });
    const firstId = created.json().id as number;

    let task = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}` });
    expect(task.json().description).toBe(
      '实现：整理了功能范围与验收标准\n方式：访谈后输出文档并评审',
    );

    const second = await app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/worklogs`,
      payload: { title: '补充验收项', achieved: '补充了边界场景' },
    });
    expect(second.statusCode).toBe(201);
    const secondId = second.json().id as number;
    expect(second.json()).toMatchObject({ how: '', files: [] });

    task = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}` });
    expect(task.json().description).toBe('实现：补充了边界场景');

    let list = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}/worklogs` });
    expect(list.json().items.map((item: { id: number }) => item.id)).toEqual([secondId, firstId]);

    const emptyTitle = await app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/worklogs`,
      payload: { title: '   ', achieved: '内容' },
    });
    expect(emptyTitle.statusCode).toBe(400);

    const missingTask = await app.inject({
      method: 'POST',
      url: '/api/tasks/99999/worklogs',
      payload: { title: '标题', achieved: '内容' },
    });
    expect(missingTask.statusCode).toBe(404);

    // 编辑最新一条：任务描述随之更新。
    const edited = await app.inject({
      method: 'PATCH',
      url: `/api/tasks/${taskId}/worklogs/${secondId}`,
      payload: {
        title: '补充验收项与边界',
        achieved: '补充了边界场景与验收步骤',
        how: '新增评审清单',
        files: ['docs/checklist.md'],
      },
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json()).toMatchObject({
      title: '补充验收项与边界',
      achieved: '补充了边界场景与验收步骤',
      how: '新增评审清单',
      files: ['docs/checklist.md'],
    });
    task = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}` });
    expect(task.json().description).toBe(
      '实现：补充了边界场景与验收步骤\n方式：新增评审清单',
    );

    // 编辑较早一条：最新描述仍来自第二条。
    const editedFirst = await app.inject({
      method: 'PATCH',
      url: `/api/tasks/${taskId}/worklogs/${firstId}`,
      payload: { achieved: '整理了范围与验收标准（更新）' },
    });
    expect(editedFirst.statusCode).toBe(200);
    task = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}` });
    expect(task.json().description).toBe(
      '实现：补充了边界场景与验收步骤\n方式：新增评审清单',
    );

    const wrongTask = await app.inject({
      method: 'PATCH',
      url: `/api/tasks/${taskId}/worklogs/99999`,
      payload: { title: '不存在' },
    });
    expect(wrongTask.statusCode).toBe(404);

    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/tasks/${taskId}/worklogs/${secondId}`,
    });
    expect(deleted.statusCode).toBe(204);
    expect(deleted.body).toBe('');
    list = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}/worklogs` });
    expect(list.json().items.map((item: { id: number }) => item.id)).toEqual([firstId]);
    task = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}` });
    expect(task.json().description).toBe(
      '实现：整理了范围与验收标准（更新）\n方式：访谈后输出文档并评审',
    );

    const missingDelete = await app.inject({
      method: 'DELETE',
      url: `/api/tasks/${taskId}/worklogs/${secondId}`,
    });
    expect(missingDelete.statusCode).toBe(404);
    const missingList = await app.inject({ method: 'GET', url: '/api/tasks/99999/worklogs' });
    expect(missingList.statusCode).toBe(404);
  });

  it('splits a worklog into a new related task and resyncs both task descriptions', async () => {
    const sessionTask = await app.inject({
      method: 'PUT',
      url: '/api/bridge/opencode/sessions/ses_split',
      headers: AUTH,
      payload: { title: '项目 · OpenCode 任务', status: 'Done', project: '项目' },
    });
    expect(sessionTask.statusCode).toBe(200);
    const taskId = sessionTask.json().id as number;

    const first = await app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/worklogs`,
      payload: {
        title: '记录一',
        achieved: '完成第一项',
        how: '方式一',
        files: ['one.ts'],
      },
    });
    const second = await app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/worklogs`,
      payload: { title: '记录二', achieved: '完成第二项', how: '方式二' },
    });
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    const firstId = first.json().id as number;
    const secondId = second.json().id as number;

    // 拆分最新一条：原任务描述回退到剩余最新记录，新任务继承来源/会话/状态/优先级。
    const split = await app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/worklogs/${secondId}/split`,
    });
    expect(split.statusCode).toBe(201);
    const newTaskId = split.json().id as number;
    expect(split.headers.location).toBe(`/api/tasks/${newTaskId}`);
    expect(split.json()).toMatchObject({
      id: newTaskId,
      title: '项目 · 记录二',
      description: '实现：完成第二项\n方式：方式二',
      status: 'Done',
      previousStatus: null,
      priority: 'Medium',
      startDate: toLocalDateString(),
      dueDate: null,
      completedDate: toLocalDateString(),
      source: 'opencode',
      project: '项目',
      activeDetail: null,
    });
    const newRow = db
      .select({ externalId: tasks.externalId, project: tasks.project })
      .from(tasks)
      .where(eq(tasks.id, newTaskId))
      .limit(1)
      .get();
    expect(newRow).toEqual({ externalId: 'ses_split', project: '项目' });

    const oldTask = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}` });
    expect(oldTask.json().description).toBe('实现：完成第一项\n方式：方式一');
    const oldLogs = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}/worklogs` });
    expect(oldLogs.json().items.map((item: { id: number }) => item.id)).toEqual([firstId]);
    const newLogs = await app.inject({ method: 'GET', url: `/api/tasks/${newTaskId}/worklogs` });
    expect(newLogs.json().items.map((item: { id: number }) => item.id)).toEqual([secondId]);
    expect(newLogs.json().items[0]).toMatchObject({
      taskId: newTaskId,
      title: '记录二',
      achieved: '完成第二项',
      source: 'manual',
    });

    // 拆分手动任务：新任务 source 为 manual，不继承会话标识。
    const manual = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      payload: { title: '手动任务', priority: 'High' },
    });
    const manualId = manual.json().id as number;
    const manualLog = await app.inject({
      method: 'POST',
      url: `/api/tasks/${manualId}/worklogs`,
      payload: { title: '手动记录', achieved: '手动完成' },
    });
    const manualSplit = await app.inject({
      method: 'POST',
      url: `/api/tasks/${manualId}/worklogs/${manualLog.json().id}/split`,
    });
    expect(manualSplit.statusCode).toBe(201);
    expect(manualSplit.json()).toMatchObject({
      title: '手动记录',
      description: '实现：手动完成',
      status: 'Todo',
      priority: 'High',
      source: 'manual',
      project: null,
      completedDate: null,
    });
    const manualNewRow = db
      .select({ externalId: tasks.externalId, project: tasks.project })
      .from(tasks)
      .where(eq(tasks.id, manualSplit.json().id as number))
      .limit(1)
      .get();
    expect(manualNewRow).toEqual({ externalId: null, project: null });

    const missingWorklog = await app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/worklogs/99999/split`,
    });
    expect(missingWorklog.statusCode).toBe(404);
    const crossTask = await app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/worklogs/${manualLog.json().id}/split`,
    });
    expect(crossTask.statusCode).toBe(404);
    const missingTask = await app.inject({
      method: 'POST',
      url: '/api/tasks/99999/worklogs/1/split',
    });
    expect(missingTask.statusCode).toBe(404);
  });
});
