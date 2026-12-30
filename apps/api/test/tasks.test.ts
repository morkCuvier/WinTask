import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { buildApp } from '../src/server.js';
import { toLocalDateString } from '../src/date.js';
import { closeDb, db } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';

describe('tasks API', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    await runMigrations();
    app = await buildApp();
  });

  beforeEach(async () => {
    resetTasks();
  });

  afterAll(async () => {
    await app.close();
    await closeDb();
  });

  // SQLite 没有 TRUNCATE ... RESTART IDENTITY：清空表并重置 AUTOINCREMENT 计数。
  function resetTasks() {
    db.run(sql`DELETE FROM tasks`);
    db.run(sql`DELETE FROM sqlite_sequence WHERE name = 'tasks'`);
  }

  async function createTask(body: Record<string, unknown>) {
    return app.inject({ method: 'POST', url: '/api/tasks', payload: body });
  }

  async function setCreatedAt(id: number, iso: string) {
    db.run(sql`UPDATE tasks SET created_at = ${Date.parse(iso)} WHERE id = ${id}`);
  }

  it('creates a task with defaults and a Location header', async () => {
    const res = await createTask({ title: '  准备周会  ', description: '   ' });
    expect(res.statusCode).toBe(201);
    expect(res.headers.location).toBe('/api/tasks/1');
    const body = res.json();
    expect(body).toMatchObject({
      id: 1,
      title: '准备周会',
      description: null,
      status: 'Todo',
      previousStatus: null,
      priority: 'Medium',
      startDate: toLocalDateString(),
      dueDate: null,
      completedDate: null,
      project: null,
    });
    expect(new Date(body.createdAt).toISOString()).toBe(body.createdAt);
    expect(new Date(body.updatedAt).toISOString()).toBe(body.updatedAt);
  });

  it('creates a task with explicit fields', async () => {
    const res = await createTask({
      title: '修复登录问题',
      description: '先复现',
      status: 'InProgress',
      priority: 'High',
      startDate: '2026-12-01',
      dueDate: '2026-12-30',
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      title: '修复登录问题',
      description: '先复现',
      status: 'InProgress',
      previousStatus: null,
      priority: 'High',
      startDate: '2026-12-01',
      dueDate: '2026-12-30',
    });
  });

  it('validates startDate like dueDate, allows clearing it and updates it with PUT', async () => {
    const invalid = await createTask({ title: '测试', startDate: '2026-02-31' });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().errors.startDate).toBeTruthy();

    const empty = await createTask({ title: '测试', startDate: '' });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().errors.startDate).toBeTruthy();

    const cleared = await createTask({ title: '无起始日期', startDate: null });
    expect(cleared.statusCode).toBe(201);
    expect(cleared.json().startDate).toBeNull();

    const created = await createTask({ title: '起始日期更新', startDate: '2026-12-01' });
    const id = created.json().id as number;
    expect(created.json().startDate).toBe('2026-12-01');

    const updated = await app.inject({
      method: 'PUT',
      url: `/api/tasks/${id}`,
      payload: {
        title: '起始日期更新',
        status: 'Todo',
        priority: 'Medium',
        startDate: '2026-12-05',
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().startDate).toBe('2026-12-05');

    const omitted = await app.inject({
      method: 'PUT',
      url: `/api/tasks/${id}`,
      payload: { title: '起始日期更新', status: 'Todo', priority: 'Medium' },
    });
    expect(omitted.statusCode).toBe(200);
    expect(omitted.json().startDate).toBeNull();
  });

  it('filters tasks by project and lists distinct project names', async () => {
    const manual = (await createTask({ title: '手动任务' })).json();
    const winTask1 = (await createTask({ title: 'WinTask 任务一', status: 'InProgress' })).json();
    const winTask2 = (await createTask({ title: 'WinTask 任务二', status: 'Done' })).json();
    const train = (await createTask({ title: 'Train 任务' })).json();
    db.run(
      sql`UPDATE tasks SET source = 'opencode', external_id = 'ses_w1', project = 'WinTask' WHERE id = ${winTask1.id}`,
    );
    db.run(
      sql`UPDATE tasks SET source = 'opencode', external_id = 'ses_w2', project = 'WinTask' WHERE id = ${winTask2.id}`,
    );
    db.run(
      sql`UPDATE tasks SET source = 'opencode', external_id = 'ses_t1', project = 'TrainPGSQLTanant' WHERE id = ${train.id}`,
    );

    const projects = await app.inject({ method: 'GET', url: '/api/tasks/projects' });
    expect(projects.statusCode).toBe(200);
    expect(projects.json()).toEqual({ items: ['TrainPGSQLTanant', 'WinTask'] });

    const byProject = await app.inject({
      method: 'GET',
      url: `/api/tasks?project=${encodeURIComponent('WinTask')}`,
    });
    expect(byProject.statusCode).toBe(200);
    expect(byProject.json().total).toBe(2);
    expect(byProject.json().items.map((task: { title: string }) => task.title).sort()).toEqual([
      'WinTask 任务一',
      'WinTask 任务二',
    ]);

    const none = await app.inject({ method: 'GET', url: '/api/tasks?project=none' });
    expect(none.statusCode).toBe(200);
    expect(none.json().total).toBe(1);
    expect(none.json().items[0].id).toBe(manual.id);

    const combined = await app.inject({
      method: 'GET',
      url: `/api/tasks?project=WinTask&status=InProgress&q=${encodeURIComponent('任务一')}`,
    });
    expect(combined.statusCode).toBe(200);
    expect(combined.json().items.map((task: { id: number }) => task.id)).toEqual([winTask1.id]);

    const noFilter = await app.inject({ method: 'GET', url: '/api/tasks' });
    expect(noFilter.json().total).toBe(4);

    const tooLong = await app.inject({
      method: 'GET',
      url: `/api/tasks?project=${'a'.repeat(101)}`,
    });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().errors.project).toBeTruthy();
  });

  it('sets completedDate on Done transitions, preserves it on repeated Done and clears on reopen', async () => {
    const today = toLocalDateString();
    // 新建即完成 → 实际完成日期记为当天。
    const createdDone = await createTask({ title: '新建即完成', status: 'Done' });
    expect(createdDone.statusCode).toBe(201);
    expect(createdDone.json()).toMatchObject({
      status: 'Done',
      completedDate: today,
      previousStatus: null,
    });

    // 勾选完成（PATCH status）：实际完成日期当天，预计截止日期保持原值。
    const created = await createTask({
      title: '有预计截止日期',
      dueDate: '2026-12-31',
      description: '计划',
    });
    const id = created.json().id as number;
    expect(created.json()).toMatchObject({ dueDate: '2026-12-31', completedDate: null });

    const done = await app.inject({
      method: 'PATCH',
      url: `/api/tasks/${id}/status`,
      payload: { status: 'Done' },
    });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({
      status: 'Done',
      previousStatus: 'Todo',
      dueDate: '2026-12-31',
      completedDate: today,
    });

    // 已完成再次标记完成：保留原有实际完成日期（不覆盖）。
    db.run(sql`UPDATE tasks SET completed_date = '2026-12-01' WHERE id = ${id}`);
    const doneAgain = await app.inject({
      method: 'PATCH',
      url: `/api/tasks/${id}/status`,
      payload: { status: 'Done' },
    });
    expect(doneAgain.json()).toMatchObject({
      status: 'Done',
      previousStatus: 'Todo',
      completedDate: '2026-12-01',
    });

    // 取消完成：清空实际完成日期，预计截止日期不变。
    const reopened = await app.inject({
      method: 'PATCH',
      url: `/api/tasks/${id}/status`,
      payload: { status: 'InProgress' },
    });
    expect(reopened.statusCode).toBe(200);
    expect(reopened.json()).toMatchObject({
      status: 'InProgress',
      previousStatus: null,
      dueDate: '2026-12-31',
      completedDate: null,
    });

    // 再次完成重新记为当天。
    const doneAgain2 = await app.inject({
      method: 'PATCH',
      url: `/api/tasks/${id}/status`,
      payload: { status: 'Done' },
    });
    expect(doneAgain2.json()).toMatchObject({
      status: 'Done',
      previousStatus: 'InProgress',
      completedDate: today,
    });

    // PUT 全量更新同样遵循状态流转规则：非 Done→Done 设当天，Done→非 Done 清空。
    const putCreate = await createTask({ title: 'PUT 完成日期', dueDate: '2026-12-20' });
    const putId = putCreate.json().id as number;
    const putDone = await app.inject({
      method: 'PUT',
      url: `/api/tasks/${putId}`,
      payload: {
        title: 'PUT 完成日期',
        status: 'Done',
        priority: 'Medium',
        dueDate: '2026-12-20',
      },
    });
    expect(putDone.statusCode).toBe(200);
    expect(putDone.json()).toMatchObject({
      status: 'Done',
      dueDate: '2026-12-20',
      completedDate: today,
    });
    db.run(sql`UPDATE tasks SET completed_date = '2026-12-02' WHERE id = ${putId}`);
    const putStillDone = await app.inject({
      method: 'PUT',
      url: `/api/tasks/${putId}`,
      payload: { title: 'PUT 完成日期', status: 'Done', priority: 'Medium', dueDate: '2026-12-25' },
    });
    expect(putStillDone.json()).toMatchObject({
      status: 'Done',
      dueDate: '2026-12-25',
      completedDate: '2026-12-02',
    });
    const putTodo = await app.inject({
      method: 'PUT',
      url: `/api/tasks/${putId}`,
      payload: {
        title: 'PUT 完成日期',
        status: 'Todo',
        priority: 'Medium',
        dueDate: '2026-12-25',
      },
    });
    expect(putTodo.json()).toMatchObject({
      status: 'Todo',
      dueDate: '2026-12-25',
      completedDate: null,
    });
  });

  it('keeps previousStatus read-only even when the client sends it', async () => {
    const res = await createTask({
      title: '只读字段测试',
      status: 'Todo',
      previousStatus: 'InProgress',
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().previousStatus).toBeNull();
  });

  it('accepts boundary lengths and rejects invalid payloads with ProblemDetails field errors', async () => {
    const maxTitle = await createTask({
      title: 'a'.repeat(200),
      description: 'b'.repeat(2000),
      dueDate: null,
    });
    expect(maxTitle.statusCode).toBe(201);
    expect(maxTitle.json().title).toHaveLength(200);
    expect(maxTitle.json().description).toHaveLength(2000);
    expect(maxTitle.json().dueDate).toBeNull();

    resetTasks();

    const emptyTitle = await createTask({ title: '   ' });
    expect(emptyTitle.statusCode).toBe(400);
    expect(emptyTitle.headers['content-type']).toContain('application/problem+json');
    expect(emptyTitle.json()).toMatchObject({
      title: '请求参数校验失败',
      status: 400,
    });
    expect(emptyTitle.json().errors.title).toBeTruthy();

    const blankTitle = await createTask({ title: '' });
    expect(blankTitle.statusCode).toBe(400);
    expect(blankTitle.json().errors.title).toBeTruthy();

    const tooLongTitle = await createTask({ title: 'a'.repeat(201) });
    expect(tooLongTitle.statusCode).toBe(400);
    expect(tooLongTitle.json().errors.title).toBeTruthy();

    const tooLongDescription = await createTask({ title: '测试', description: 'b'.repeat(2001) });
    expect(tooLongDescription.statusCode).toBe(400);
    expect(tooLongDescription.json().errors.description).toBeTruthy();

    const invalidDate = await createTask({ title: '测试', dueDate: '2026-02-31' });
    expect(invalidDate.statusCode).toBe(400);
    expect(invalidDate.json().errors.dueDate).toBeTruthy();

    const emptyDate = await createTask({ title: '测试', dueDate: '' });
    expect(emptyDate.statusCode).toBe(400);
    expect(emptyDate.json().errors.dueDate).toBeTruthy();

    const invalidStatus = await createTask({ title: '测试', status: 'Unknown' });
    expect(invalidStatus.statusCode).toBe(400);
    expect(invalidStatus.json().errors.status).toBeTruthy();
  });

  it('orders unfinished first, due date ascending with nulls last, then created_at and id descending', async () => {
    const ids: number[] = [];
    for (const body of [
      { title: 't1', dueDate: '2026-12-30' },
      { title: 't2', dueDate: '2026-12-30' },
      { title: 't3', dueDate: '2026-12-30' },
      { title: 't4', status: 'InProgress' },
      { title: 't5', status: 'Done', dueDate: '2026-01-01' },
    ]) {
      const res = await createTask(body);
      expect(res.statusCode).toBe(201);
      ids.push(res.json().id);
    }

    await setCreatedAt(ids[0], '2026-12-01T10:00:00.000Z');
    await setCreatedAt(ids[1], '2026-12-01T10:00:00.000Z');
    await setCreatedAt(ids[2], '2026-12-01T11:00:00.000Z');
    await setCreatedAt(ids[3], '2026-12-01T12:00:00.000Z');
    await setCreatedAt(ids[4], '2026-12-01T13:00:00.000Z');

    const res = await app.inject({ method: 'GET', url: '/api/tasks' });
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(5);
    expect(typeof res.json().total).toBe('number');
    expect(res.json().items.map((t: { title: string }) => t.title)).toEqual([
      't3',
      't2',
      't1',
      't4',
      't5',
    ]);
  });

  it('lists tasks with multi-value status, fixed ordering, search escaping and pagination', async () => {
    await createTask({ title: 'A 待办', dueDate: '2026-12-30' });
    await createTask({ title: 'B 进行中', status: 'InProgress' });
    await createTask({ title: 'C 已完成', status: 'Done', dueDate: '2026-12-01' });
    await createTask({ title: '100% 完成', description: '含下划线 a_b' });

    const unfinished = await app.inject({
      method: 'GET',
      url: '/api/tasks?status=Todo&status=InProgress',
    });
    expect(unfinished.statusCode).toBe(200);
    const unfinishedBody = unfinished.json();
    expect(typeof unfinishedBody.total).toBe('number');
    expect(unfinishedBody.total).toBe(3);
    expect(unfinishedBody.items.map((t: { title: string }) => t.title)).toEqual([
      'A 待办',
      '100% 完成',
      'B 进行中',
    ]);

    const percentSearch = await app.inject({
      method: 'GET',
      url: `/api/tasks?q=${encodeURIComponent('%')}`,
    });
    expect(percentSearch.json().total).toBe(1);
    expect(percentSearch.json().items[0].title).toBe('100% 完成');

    const underscoreSearch = await app.inject({
      method: 'GET',
      url: `/api/tasks?q=${encodeURIComponent('_')}`,
    });
    expect(underscoreSearch.json().total).toBe(1);
    expect(underscoreSearch.json().items[0].title).toBe('100% 完成');

    const page = await app.inject({ method: 'GET', url: '/api/tasks?page=2&pageSize=2' });
    expect(page.statusCode).toBe(200);
    expect(page.json()).toMatchObject({ total: 4, page: 2, pageSize: 2 });
    expect(page.json().items).toHaveLength(2);

    const outOfRange = await app.inject({ method: 'GET', url: '/api/tasks?page=99&pageSize=2' });
    expect(outOfRange.statusCode).toBe(200);
    expect(outOfRange.json()).toMatchObject({ total: 4, page: 99, pageSize: 2, items: [] });

    const badPageSize = await app.inject({ method: 'GET', url: '/api/tasks?pageSize=101' });
    expect(badPageSize.statusCode).toBe(400);
    expect(badPageSize.headers['content-type']).toContain('application/problem+json');
    expect(badPageSize.json().errors.pageSize).toBeTruthy();

    const zeroPage = await app.inject({ method: 'GET', url: '/api/tasks?page=0' });
    expect(zeroPage.statusCode).toBe(400);
  });

  it('searches title and description case-insensitively and filters a single status', async () => {
    await createTask({ title: 'Fix Login Bug', description: 'Auth flow' });
    await createTask({ title: '文档整理', description: 'Database Migration Notes' });
    await createTask({ title: '已完成任务', status: 'Done' });

    const byTitle = await app.inject({ method: 'GET', url: '/api/tasks?q=login' });
    expect(byTitle.statusCode).toBe(200);
    expect(byTitle.json().total).toBe(1);
    expect(byTitle.json().items[0].title).toBe('Fix Login Bug');

    const byDescription = await app.inject({ method: 'GET', url: '/api/tasks?q=MIGRATION' });
    expect(byDescription.statusCode).toBe(200);
    expect(byDescription.json().total).toBe(1);
    expect(byDescription.json().items[0].title).toBe('文档整理');

    const doneOnly = await app.inject({ method: 'GET', url: '/api/tasks?status=Done' });
    expect(doneOnly.statusCode).toBe(200);
    expect(doneOnly.json().total).toBe(1);
    expect(doneOnly.json().items[0].title).toBe('已完成任务');

    const emptyQuery = await app.inject({ method: 'GET', url: '/api/tasks?q=' });
    expect(emptyQuery.statusCode).toBe(200);
    expect(emptyQuery.json().total).toBe(3);

    const invalidStatus = await app.inject({ method: 'GET', url: '/api/tasks?status=' });
    expect(invalidStatus.statusCode).toBe(400);
    expect(invalidStatus.json().errors.status).toBeTruthy();
  });

  it('gets a single task and returns 404 ProblemDetails when missing', async () => {
    const created = await createTask({ title: '单条查询' });
    const id = created.json().id;

    const found = await app.inject({ method: 'GET', url: `/api/tasks/${id}` });
    expect(found.statusCode).toBe(200);
    expect(found.json().title).toBe('单条查询');

    const missing = await app.inject({ method: 'GET', url: '/api/tasks/99999' });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['content-type']).toContain('application/problem+json');
    expect(missing.json()).toEqual({ title: '任务不存在', status: 404 });
  });

  it('returns ProblemDetails for invalid ids, unknown routes, missing body and malformed JSON', async () => {
    const invalidId = await app.inject({ method: 'GET', url: '/api/tasks/not-a-number' });
    expect(invalidId.statusCode).toBe(400);
    expect(invalidId.headers['content-type']).toContain('application/problem+json');
    expect(invalidId.json()).toMatchObject({ title: '请求参数校验失败', status: 400 });
    expect(invalidId.json().errors.id).toBeTruthy();

    const zeroId = await app.inject({ method: 'GET', url: '/api/tasks/0' });
    expect(zeroId.statusCode).toBe(400);
    expect(zeroId.headers['content-type']).toContain('application/problem+json');

    const unknownRoute = await app.inject({ method: 'GET', url: '/api/does-not-exist' });
    expect(unknownRoute.statusCode).toBe(404);
    expect(unknownRoute.headers['content-type']).toContain('application/problem+json');
    expect(unknownRoute.json()).toEqual({ title: '接口不存在', status: 404 });

    const missingBody = await app.inject({ method: 'POST', url: '/api/tasks' });
    expect(missingBody.statusCode).toBe(400);
    expect(missingBody.headers['content-type']).toContain('application/problem+json');
    expect(missingBody.json()).toMatchObject({ title: '请求参数校验失败', status: 400 });

    const malformed = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { 'content-type': 'application/json' },
      payload: '{"title":',
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.headers['content-type']).toContain('application/problem+json');
    expect(malformed.json()).toEqual({ title: '请求参数校验失败', status: 400 });
  });

  it('enforces the previous_status only-done invariant at the database level', async () => {
    let error: unknown;
    try {
      db.run(
        sql`INSERT INTO tasks (title, status, previous_status) VALUES ('非法状态', 'Todo', 'InProgress')`,
      );
    } catch (err) {
      error = err;
    }
    expect(error).toBeDefined();
    const wrapped = error as {
      code?: string;
      message?: string;
      cause?: { code?: string; message?: string };
    };
    const cause = wrapped.cause ?? wrapped;
    expect(cause.code).toBe('SQLITE_CONSTRAINT_CHECK');
    expect(cause.message).toContain('ck_tasks_previous_status_only_done');
  });

  it('PUT fully updates all fields, advances updatedAt with the database clock and returns 404 when missing', async () => {
    const created = await createTask({
      title: '旧标题',
      description: '旧描述',
      status: 'InProgress',
      priority: 'Low',
      dueDate: '2026-12-01',
    });
    const id = created.json().id;
    const oldUpdatedAt = '2026-01-01T00:00:00.000Z';
    db.run(sql`UPDATE tasks SET updated_at = ${Date.parse(oldUpdatedAt)} WHERE id = ${id}`);

    const res = await app.inject({
      method: 'PUT',
      url: `/api/tasks/${id}`,
      payload: {
        title: '  新标题  ',
        description: '  新描述  ',
        status: 'Todo',
        priority: 'High',
        dueDate: '2027-01-15',
        previousStatus: 'InProgress',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id,
      title: '新标题',
      description: '新描述',
      status: 'Todo',
      previousStatus: null,
      priority: 'High',
      dueDate: '2027-01-15',
      createdAt: created.json().createdAt,
    });
    expect(new Date(res.json().updatedAt).getTime()).toBeGreaterThan(new Date(oldUpdatedAt).getTime());

    // PUT 是全量更新：省略 description / dueDate 时重置为 null，空白描述归一化为 null。
    const cleared = await app.inject({
      method: 'PUT',
      url: `/api/tasks/${id}`,
      payload: { title: '仅标题', description: '   ', status: 'Todo', priority: 'Medium' },
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json()).toMatchObject({
      title: '仅标题',
      description: null,
      startDate: null,
      dueDate: null,
      priority: 'Medium',
    });

    const invalid = await app.inject({
      method: 'PUT',
      url: `/api/tasks/${id}`,
      payload: { title: '   ', status: 'Todo', priority: 'High' },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.headers['content-type']).toContain('application/problem+json');
    expect(invalid.json()).toMatchObject({ title: '请求参数校验失败', status: 400 });
    expect(invalid.json().errors.title).toBeTruthy();

    const missing = await app.inject({
      method: 'PUT',
      url: '/api/tasks/99999',
      payload: { title: '不存在', status: 'Todo', priority: 'Low' },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['content-type']).toContain('application/problem+json');
    expect(missing.json()).toEqual({ title: '任务不存在', status: 404 });
  });

  it('PUT applies the same previousStatus transitions as PATCH', async () => {
    const created = await createTask({ title: 'PUT 状态流转', status: 'InProgress' });
    const id = created.json().id;
    const put = (status: string) =>
      app.inject({
        method: 'PUT',
        url: `/api/tasks/${id}`,
        payload: { title: 'PUT 状态流转', status, priority: 'Medium' },
      });

    let res = await put('Done');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'Done', previousStatus: 'InProgress' });

    res = await put('Done');
    expect(res.json()).toMatchObject({ status: 'Done', previousStatus: 'InProgress' });

    res = await put('Todo');
    expect(res.json()).toMatchObject({ status: 'Todo', previousStatus: null });

    res = await put('Done');
    expect(res.json()).toMatchObject({ status: 'Done', previousStatus: 'Todo' });

    res = await put('InProgress');
    expect(res.json()).toMatchObject({ status: 'InProgress', previousStatus: null });
  });

  it('PATCH transitions status atomically, updates updatedAt and returns 400/404 ProblemDetails', async () => {
    const todo = (await createTask({ title: 'Todo 任务' })).json();
    const patch = (id: number, payload: Record<string, unknown>) =>
      app.inject({ method: 'PATCH', url: `/api/tasks/${id}/status`, payload });

    let res = await patch(todo.id, { status: 'Done' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'Done', previousStatus: 'Todo' });

    // Todo → Done → Done：保持原 previousStatus。
    res = await patch(todo.id, { status: 'Done' });
    expect(res.json()).toMatchObject({ status: 'Done', previousStatus: 'Todo' });

    // Done → InProgress：清空 previousStatus；随后 InProgress → Done 再记录 InProgress。
    res = await patch(todo.id, { status: 'InProgress' });
    expect(res.json()).toMatchObject({ status: 'InProgress', previousStatus: null });

    res = await patch(todo.id, { status: 'Done' });
    expect(res.json()).toMatchObject({ status: 'Done', previousStatus: 'InProgress' });

    res = await patch(todo.id, { status: 'Todo' });
    expect(res.json()).toMatchObject({ status: 'Todo', previousStatus: null });

    // 新建即 Done：previousStatus 为 null；取消完成回退到 Todo 后仍为 null。
    const createdDone = (await createTask({ title: '新建即完成', status: 'Done' })).json();
    expect(createdDone.previousStatus).toBeNull();
    res = await patch(createdDone.id, { status: 'Todo' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'Todo', previousStatus: null });

    const oldUpdatedAt = '2026-01-01T00:00:00.000Z';
    db.run(sql`UPDATE tasks SET updated_at = ${Date.parse(oldUpdatedAt)} WHERE id = ${todo.id}`);
    res = await patch(todo.id, { status: 'Done' });
    expect(new Date(res.json().updatedAt).getTime()).toBeGreaterThan(new Date(oldUpdatedAt).getTime());

    const badStatus = await patch(todo.id, { status: 'Unknown' });
    expect(badStatus.statusCode).toBe(400);
    expect(badStatus.headers['content-type']).toContain('application/problem+json');
    expect(badStatus.json()).toMatchObject({ title: '请求参数校验失败', status: 400 });
    expect(badStatus.json().errors.status).toBeTruthy();

    const missing = await patch(99999, { status: 'Done' });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['content-type']).toContain('application/problem+json');
    expect(missing.json()).toEqual({ title: '任务不存在', status: 404 });
  });

  it('DELETE removes a task with 204 and empty body, then returns 404 on repeat GET/DELETE', async () => {
    const created = (await createTask({ title: '待删除任务' })).json();

    const res = await app.inject({ method: 'DELETE', url: `/api/tasks/${created.id}` });
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe('');
    expect(res.headers['content-type']).toBeUndefined();

    const found = await app.inject({ method: 'GET', url: `/api/tasks/${created.id}` });
    expect(found.statusCode).toBe(404);
    expect(found.headers['content-type']).toContain('application/problem+json');
    expect(found.json()).toEqual({ title: '任务不存在', status: 404 });

    const again = await app.inject({ method: 'DELETE', url: `/api/tasks/${created.id}` });
    expect(again.statusCode).toBe(404);
    expect(again.headers['content-type']).toContain('application/problem+json');
    expect(again.json()).toEqual({ title: '任务不存在', status: 404 });

    const list = await app.inject({ method: 'GET', url: '/api/tasks' });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({ total: 0, items: [] });
  });

  it('supports Tauri and Vite origins in CORS', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/api/tasks',
      headers: {
        origin: 'http://tauri.localhost',
        'access-control-request-method': 'GET',
      },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('http://tauri.localhost');

    const actual = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { origin: 'http://tauri.localhost' },
    });
    expect(actual.statusCode).toBe(200);
    expect(actual.headers['access-control-allow-origin']).toBe('http://tauri.localhost');

    const notAllowed = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { origin: 'http://evil.example' },
    });
    expect(notAllowed.headers['access-control-allow-origin']).toBeUndefined();
  });
});
