import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { buildApp } from '../src/server.js';
import { closeDb, db } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';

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
});
