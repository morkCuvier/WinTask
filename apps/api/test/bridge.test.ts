import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { buildApp } from '../src/server.js';
import { toLocalDateString } from '../src/date.js';
import { closeDb, db } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';

const AUTH = { authorization: 'Bearer test-bridge-token' };

describe('opencode bridge API', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    await runMigrations();
    app = await buildApp();
  });

  beforeEach(() => {
    db.run(sql`DELETE FROM task_runs`);
    db.run(sql`DELETE FROM tasks`);
    db.run(sql`DELETE FROM sqlite_sequence WHERE name IN ('tasks', 'task_runs')`);
  });

  afterAll(async () => {
    await app.close();
    await closeDb();
  });

  function putSession(sessionId: string, payload: Record<string, unknown>) {
    return app.inject({
      method: 'PUT',
      url: `/api/bridge/opencode/sessions/${sessionId}`,
      headers: AUTH,
      payload,
    });
  }

  function startRun(sessionId: string, payload: Record<string, unknown>) {
    return app.inject({
      method: 'POST',
      url: `/api/bridge/opencode/sessions/${sessionId}/runs/start`,
      headers: AUTH,
      payload,
    });
  }

  function endRun(sessionId: string, payload: Record<string, unknown>) {
    return app.inject({
      method: 'POST',
      url: `/api/bridge/opencode/sessions/${sessionId}/runs/end`,
      headers: AUTH,
      payload,
    });
  }

  function getRuns(taskId: number) {
    return app.inject({ method: 'GET', url: `/api/tasks/${taskId}/runs` });
  }

  it('rejects missing or wrong bridge token with ProblemDetails 401', async () => {
    const missing = await app.inject({
      method: 'PUT',
      url: '/api/bridge/opencode/sessions/s1',
      payload: { title: 'x' },
    });
    expect(missing.statusCode).toBe(401);
    expect(missing.headers['content-type']).toContain('application/problem+json');
    expect(missing.json()).toEqual({ title: '未授权', status: 401 });

    const wrong = await app.inject({
      method: 'GET',
      url: '/api/bridge/tasks',
      headers: { authorization: 'Bearer wrong-token' },
    });
    expect(wrong.statusCode).toBe(401);
  });

  it('upserts a session task idempotently and keeps status transitions', async () => {
    const first = await putSession('ses_1', {
      title: 'WinTask · 修复登录 bug',
      description: '来自 OpenCode',
      status: 'Todo',
      project: 'WinTask',
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      id: 1,
      title: 'WinTask · 修复登录 bug',
      description: '来自 OpenCode',
      status: 'Todo',
      previousStatus: null,
      source: 'opencode',
      startDate: toLocalDateString(),
      project: 'WinTask',
      activeDetail: null,
    });

    const renamed = await putSession('ses_1', { title: 'WinTask · 修复登录问题' });
    expect(renamed.json()).toMatchObject({
      id: 1,
      title: 'WinTask · 修复登录问题',
      status: 'Todo',
      project: 'WinTask',
    });

    const running = await putSession('ses_1', {
      status: 'InProgress',
      activeDetail: '正在读取文件',
    });
    expect(running.json()).toMatchObject({
      status: 'InProgress',
      previousStatus: null,
      activeDetail: '正在读取文件',
    });

    const done = await putSession('ses_1', { status: 'Done' });
    expect(done.json()).toMatchObject({
      status: 'Done',
      previousStatus: 'InProgress',
      activeDetail: null,
    });

    const reopened = await putSession('ses_1', { status: 'Todo' });
    expect(reopened.json()).toMatchObject({
      status: 'Todo',
      previousStatus: null,
      project: 'WinTask',
    });

    const list = await app.inject({ method: 'GET', url: '/api/tasks' });
    expect(list.json().total).toBe(1);
    expect(list.json().items[0]).toMatchObject({ source: 'opencode' });
  });

  it('starts and ends runs, records history and stays idempotent', async () => {
    const start = await startRun('ses_run', { runId: 'run-1', title: '实现任务面板' });
    expect(start.statusCode).toBe(200);
    const { taskId, runId } = start.json() as { taskId: number; runId: number };
    expect(taskId).toBe(1);
    expect(runId).toBe(1);

    const repeatStart = await startRun('ses_run', { runId: 'run-1' });
    expect(repeatStart.json()).toEqual({ taskId: 1, runId: 1 });

    const detail = await putSession('ses_run', { activeDetail: '正在调用工具 read' });
    expect(detail.json()).toMatchObject({
      status: 'InProgress',
      activeDetail: '正在调用工具 read',
      source: 'opencode',
      title: '实现任务面板',
    });

    const end = await endRun('ses_run', {
      runId: 'run-1',
      status: 'succeeded',
      summary: '已完成并通过测试',
    });
    expect(end.json()).toEqual({ taskId: 1, runId: 1 });

    const task = await app.inject({ method: 'GET', url: '/api/tasks/1' });
    expect(task.json()).toMatchObject({
      status: 'Done',
      previousStatus: 'InProgress',
      activeDetail: null,
    });

    const repeatEnd = await endRun('ses_run', {
      runId: 'run-1',
      status: 'succeeded',
      summary: '已完成并通过测试',
    });
    expect(repeatEnd.json()).toEqual({ taskId: 1, runId: 1 });

    let runs = await getRuns(1);
    expect(runs.statusCode).toBe(200);
    expect(runs.json().items).toHaveLength(1);
    expect(runs.json().items[0]).toMatchObject({
      taskId: 1,
      status: 'succeeded',
      sessionId: 'ses_run',
      summary: '已完成并通过测试',
    });
    expect(runs.json().items[0].endedAt).toBeTruthy();

    // 第二次执行失败：任务回到 Todo，历史保留两条。
    const start2 = await startRun('ses_run', { runId: 'run-2' });
    expect(start2.statusCode).toBe(200);
    const end2 = await endRun('ses_run', {
      runId: 'run-2',
      status: 'failed',
      summary: '命令执行失败',
    });
    expect(end2.statusCode).toBe(200);
    const afterFail = await app.inject({ method: 'GET', url: '/api/tasks/1' });
    expect(afterFail.json()).toMatchObject({
      status: 'Todo',
      activeDetail: null,
    });
    runs = await getRuns(1);
    expect(runs.json().items.map((run: { status: string }) => run.status)).toEqual([
      'failed',
      'succeeded',
    ]);
    expect(runs.json().items[0].summary).toBe('命令执行失败');
  });

  it('deduplicates concurrent duplicate runs from multiple plugin instances', async () => {
    const firstStart = await startRun('ses_dup', { runId: 'evt-a', title: '重复执行' });
    const secondStart = await startRun('ses_dup', { runId: 'evt-b', title: '重复执行' });
    expect(secondStart.json()).toEqual(firstStart.json());

    const firstEnd = await endRun('ses_dup', { runId: 'evt-a', status: 'succeeded' });
    const secondEnd = await endRun('ses_dup', { runId: 'evt-b', status: 'succeeded' });
    expect(secondEnd.json()).toEqual(firstEnd.json());

    const runs = await getRuns(firstEnd.json().taskId);
    expect(runs.json().items).toHaveLength(1);
    expect(runs.json().items[0]).toMatchObject({ status: 'succeeded', sessionId: 'ses_dup' });
  });

  it('applies a user-triggered summary as a worklog record without overriding the task title', async () => {
    const started = await startRun('ses_sum', {
      runId: 'run-sum',
      title: 'WinTask · OpenCode 任务',
      project: 'WinTask',
    });
    expect(started.statusCode).toBe(200);
    const ended = await endRun('ses_sum', {
      runId: 'run-sum',
      status: 'succeeded',
      title: 'WinTask · 立即开课模块课程类别逻辑',
      project: 'WinTask',
    });
    expect(ended.statusCode).toBe(200);

    const before = await app.inject({ method: 'GET', url: '/api/tasks/1' });
    expect(before.json()).toMatchObject({
      title: 'WinTask · 立即开课模块课程类别逻辑',
      description: null,
      status: 'Done',
      source: 'opencode',
      project: 'WinTask',
    });
    const worklogsBefore = await app.inject({ method: 'GET', url: '/api/tasks/1/worklogs' });
    expect(worklogsBefore.json().items).toHaveLength(0);

    const summary = await app.inject({
      method: 'POST',
      url: '/api/bridge/opencode/sessions/ses_sum/summary',
      headers: AUTH,
      payload: {
        title: '补齐租户启停字段',
        achieved: '补齐租户启停数据库字段并验证',
        how: '修改迁移与接口，运行测试',
        files: ['apps/api/src/db/schema.ts', 'apps/api/drizzle/0002.sql'],
        tools: ['edit×2', 'shell×1'],
      },
    });
    expect(summary.statusCode).toBe(200);
    expect(summary.json()).toMatchObject({
      task: {
        id: 1,
        // 标题来源为 OpenCode 会话标题，总结只写工作内容记录与描述。
        title: 'WinTask · 立即开课模块课程类别逻辑',
        description: '实现：补齐租户启停数据库字段并验证\n方式：修改迁移与接口，运行测试',
        status: 'Done',
        project: 'WinTask',
      },
      worklog: {
        taskId: 1,
        title: '补齐租户启停字段',
        achieved: '补齐租户启停数据库字段并验证',
        how: '修改迁移与接口，运行测试',
        files: ['apps/api/src/db/schema.ts', 'apps/api/drizzle/0002.sql'],
        tools: ['edit×2', 'shell×1'],
        source: 'opencode-summary',
        sessionId: 'ses_sum',
      },
    });
    expect(summary.json().tasks).toHaveLength(1);
    expect(summary.json().worklogs).toHaveLength(1);

    const worklogs = await app.inject({ method: 'GET', url: '/api/tasks/1/worklogs' });
    expect(worklogs.json().items).toHaveLength(1);
    expect(worklogs.json().items[0].achieved).toBe('补齐租户启停数据库字段并验证');

    const missing = await app.inject({
      method: 'POST',
      url: '/api/bridge/opencode/sessions/ses_missing/summary',
      headers: AUTH,
      payload: { title: '不存在的会话', achieved: '实现' },
    });
    expect(missing.statusCode).toBe(404);
    const invalid = await app.inject({
      method: 'POST',
      url: '/api/bridge/opencode/sessions/ses_sum/summary',
      headers: AUTH,
      payload: { title: '   ', achieved: '实现' },
    });
    expect(invalid.statusCode).toBe(400);
  });

  it('splits a session summary into multiple project-prefixed tasks and reuses same-title tasks', async () => {
    await startRun('ses_multi', {
      runId: 'run-multi',
      title: 'WinTask · OpenCode 任务',
      project: 'WinTask',
    });
    await endRun('ses_multi', {
      runId: 'run-multi',
      status: 'succeeded',
      title: 'WinTask · OpenCode 任务',
      project: 'WinTask',
    });

    const first = await app.inject({
      method: 'POST',
      url: '/api/bridge/opencode/sessions/ses_multi/summary',
      headers: AUTH,
      payload: {
        items: [
          { title: '工作项 A', achieved: '完成 A', how: '方式 A', files: ['a.ts'] },
          { title: '工作项 B', achieved: '完成 B', how: '方式 B', files: ['b.ts'] },
        ],
        tools: ['edit×3'],
      },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      task: {
        id: 1,
        title: 'WinTask · OpenCode 任务',
        description: '实现：完成 A\n方式：方式 A',
        status: 'Done',
        project: 'WinTask',
      },
      worklog: { taskId: 1, title: '工作项 A', files: ['a.ts'], tools: ['edit×3'] },
    });
    expect(first.json().tasks).toHaveLength(2);
    expect(first.json().worklogs).toHaveLength(2);
    expect(first.json().tasks[1]).toMatchObject({
      title: 'WinTask · 工作项 B',
      description: '实现：完成 B\n方式：方式 B',
      status: 'Done',
      previousStatus: null,
      source: 'opencode',
      project: 'WinTask',
      startDate: toLocalDateString(),
      dueDate: null,
    });
    const list = await app.inject({ method: 'GET', url: '/api/tasks' });
    expect(list.json().total).toBe(2);
    expect(list.json().items.map((task: { title: string }) => task.title).sort()).toEqual([
      'WinTask · OpenCode 任务',
      'WinTask · 工作项 B',
    ]);

    // 再次总结同名工作项：复用已有任务，不重复创建；主任务标题保持会话标题。
    const again = await app.inject({
      method: 'POST',
      url: '/api/bridge/opencode/sessions/ses_multi/summary',
      headers: AUTH,
      payload: {
        items: [
          { title: '工作项 A', achieved: '完成 A（更新）', how: '方式 A2' },
          { title: '工作项 B', achieved: '完成 B（更新）', how: '方式 B2' },
        ],
      },
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().tasks.map((task: { id: number }) => task.id)).toEqual([1, 2]);
    expect(again.json().tasks[0]).toMatchObject({
      id: 1,
      title: 'WinTask · OpenCode 任务',
      description: '实现：完成 A（更新）\n方式：方式 A2',
    });
    expect(again.json().tasks[1]).toMatchObject({
      id: 2,
      title: 'WinTask · 工作项 B',
      description: '实现：完成 B（更新）\n方式：方式 B2',
    });
    const listAgain = await app.inject({ method: 'GET', url: '/api/tasks' });
    expect(listAgain.json().total).toBe(2);
    const logsB = await app.inject({ method: 'GET', url: '/api/tasks/2/worklogs' });
    expect(logsB.json().items).toHaveLength(2);
    expect(logsB.json().items[0].achieved).toBe('完成 B（更新）');
  });

  it('targets a chosen related task, rejects a foreign taskId and syncs only the primary session task', async () => {
    await startRun('ses_target', {
      runId: 'run-target',
      title: 'WinTask · OpenCode 任务',
      project: 'WinTask',
    });
    await endRun('ses_target', {
      runId: 'run-target',
      status: 'succeeded',
      title: 'WinTask · OpenCode 任务',
      project: 'WinTask',
    });
    const first = await app.inject({
      method: 'POST',
      url: '/api/bridge/opencode/sessions/ses_target/summary',
      headers: AUTH,
      payload: {
        items: [
          { title: '工作项 A', achieved: '完成 A' },
          { title: '工作项 B', achieved: '完成 B' },
        ],
      },
    });
    expect(first.statusCode).toBe(200);

    // taskId 指向同会话的第二条任务：第一项写回它，不覆盖主任务，标题保持会话标题。
    const targeted = await app.inject({
      method: 'POST',
      url: '/api/bridge/opencode/sessions/ses_target/summary',
      headers: AUTH,
      payload: {
        taskId: 2,
        items: [{ title: '工作项 B', achieved: '定向更新 B', how: '定向方式' }],
      },
    });
    expect(targeted.statusCode).toBe(200);
    expect(targeted.json().task).toMatchObject({
      id: 2,
      title: 'WinTask · 工作项 B',
      description: '实现：定向更新 B\n方式：定向方式',
      project: 'WinTask',
    });
    const primary = await app.inject({ method: 'GET', url: '/api/tasks/1' });
    expect(primary.json()).toMatchObject({
      title: 'WinTask · OpenCode 任务',
      description: '实现：完成 A',
    });
    const logsB = await app.inject({ method: 'GET', url: '/api/tasks/2/worklogs' });
    expect(logsB.json().items).toHaveLength(2);

    // 不属于该会话的 taskId 返回 404。
    await putSession('ses_other', { title: '其他会话任务' });
    const foreign = await app.inject({
      method: 'POST',
      url: '/api/bridge/opencode/sessions/ses_target/summary',
      headers: AUTH,
      payload: { taskId: 3, items: [{ title: '不应写入', achieved: 'x' }] },
    });
    expect(foreign.statusCode).toBe(404);

    // 自动同步只更新最早的“主任务”，不影响同会话拆出的任务。
    const synced = await putSession('ses_target', {
      title: 'WinTask · 同步后的会话标题',
      status: 'Done',
    });
    expect(synced.statusCode).toBe(200);
    expect(synced.json()).toMatchObject({ id: 1, title: 'WinTask · 同步后的会话标题' });
    const related = await app.inject({ method: 'GET', url: '/api/tasks/2' });
    expect(related.json().title).toBe('WinTask · 工作项 B');
  });

  it('accepts project updates on session sync and run events without clearing the existing project', async () => {
    const start = await startRun('ses_proj', {
      runId: 'run-proj',
      title: 'WinTask · 会话标题',
      detail: 'OpenCode 执行中',
      project: 'WinTask',
    });
    expect(start.statusCode).toBe(200);
    const taskId = start.json().taskId as number;
    const task1 = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}` });
    expect(task1.json()).toMatchObject({
      title: 'WinTask · 会话标题',
      project: 'WinTask',
      status: 'InProgress',
      startDate: toLocalDateString(),
    });

    const updated = await putSession('ses_proj', { title: 'WinTask · 新会话标题' });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({
      title: 'WinTask · 新会话标题',
      project: 'WinTask',
      status: 'InProgress',
    });

    // 空项目不覆盖已有项目名（防止插件缺 location 时清掉 project）。
    const emptyProject = await putSession('ses_proj', { project: '' });
    expect(emptyProject.statusCode).toBe(200);
    expect(emptyProject.json().project).toBe('WinTask');

    const end = await endRun('ses_proj', {
      runId: 'run-proj',
      status: 'succeeded',
      title: 'WinTask · 新会话标题',
      project: 'WinTask',
    });
    expect(end.statusCode).toBe(200);
    const done = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}` });
    expect(done.json()).toMatchObject({
      title: 'WinTask · 新会话标题',
      project: 'WinTask',
      status: 'Done',
    });

    // runs/end 首次创建会话任务也保存 project。
    const endOnly = await endRun('ses_proj_end', {
      runId: 'run-proj-end',
      status: 'interrupted',
      title: 'TrainPGSQLTanant · 取消的任务',
      project: 'TrainPGSQLTanant',
    });
    const created = await app.inject({
      method: 'GET',
      url: `/api/tasks/${endOnly.json().taskId}`,
    });
    expect(created.json()).toMatchObject({
      title: 'TrainPGSQLTanant · 取消的任务',
      project: 'TrainPGSQLTanant',
      status: 'Todo',
    });

    // summary 带 project 可给缺项目的老任务补写 project，标题保持不变。
    const legacy = await putSession('ses_legacy', { title: 'OpenCode 任务 · 旧标题' });
    expect(legacy.json().project).toBeNull();
    const summary = await app.inject({
      method: 'POST',
      url: '/api/bridge/opencode/sessions/ses_legacy/summary',
      headers: AUTH,
      payload: {
        project: '旧项目',
        items: [{ title: '旧项目工作项', achieved: '完成旧项目工作项' }],
      },
    });
    expect(summary.statusCode).toBe(200);
    expect(summary.json().task).toMatchObject({
      id: legacy.json().id,
      title: 'OpenCode 任务 · 旧标题',
      project: '旧项目',
      description: '实现：完成旧项目工作项',
    });
  });

  it('tolerates an end event without a prior start (plugin reload / missed event)', async () => {
    const end = await endRun('ses_lost', {
      runId: 'run-lost',
      status: 'interrupted',
      summary: 'user',
    });
    expect(end.statusCode).toBe(200);
    const { taskId } = end.json() as { taskId: number };

    const task = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}` });
    expect(task.json()).toMatchObject({
      status: 'Todo',
      source: 'opencode',
      activeDetail: null,
    });
    const runs = await getRuns(taskId);
    expect(runs.json().items).toHaveLength(1);
    expect(runs.json().items[0]).toMatchObject({
      status: 'interrupted',
      sessionId: 'ses_lost',
      summary: 'user',
    });
  });

  it('lets OpenCode tools list, start and complete WinTask tasks', async () => {
    const manual = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      payload: { title: '手动待办', priority: 'High' },
    });
    expect(manual.statusCode).toBe(201);
    const manualId = manual.json().id as number;
    expect(manual.json()).toMatchObject({ source: 'manual', project: null, activeDetail: null });

    const opencode = await startRun('ses_tool', { runId: 'run-tool', title: 'OpenCode 自己的任务' });
    expect(opencode.statusCode).toBe(200);

    const list = await app.inject({
      method: 'GET',
      url: '/api/bridge/tasks?status=Todo&source=manual&limit=10',
      headers: AUTH,
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().items.map((task: { id: number }) => task.id)).toEqual([manualId]);

    const started = await app.inject({
      method: 'POST',
      url: `/api/bridge/tasks/${manualId}/start`,
      headers: AUTH,
      payload: { detail: 'OpenCode 处理中' },
    });
    expect(started.statusCode).toBe(200);
    expect(started.json()).toMatchObject({
      id: manualId,
      status: 'InProgress',
      activeDetail: 'OpenCode 处理中',
      source: 'manual',
    });

    const completed = await app.inject({
      method: 'POST',
      url: `/api/bridge/tasks/${manualId}/complete`,
      headers: AUTH,
      payload: { summary: '已修复', sessionId: 'ses_tool', source: 'mcp' },
    });
    expect(completed.statusCode).toBe(200);
    expect(completed.json()).toMatchObject({
      id: manualId,
      status: 'Done',
      previousStatus: 'InProgress',
      activeDetail: null,
      description: '实现：已修复',
    });
    const worklogs = await app.inject({
      method: 'GET',
      url: `/api/tasks/${manualId}/worklogs`,
    });
    expect(worklogs.json().items).toHaveLength(1);
    expect(worklogs.json().items[0]).toMatchObject({
      title: '手动待办',
      achieved: '已修复',
      source: 'mcp',
      sessionId: 'ses_tool',
    });

    const completedAgain = await app.inject({
      method: 'POST',
      url: `/api/bridge/tasks/${manualId}/complete`,
      headers: AUTH,
      payload: { summary: '重复调用' },
    });
    expect(completedAgain.statusCode).toBe(200);
    const worklogsAgain = await app.inject({
      method: 'GET',
      url: `/api/tasks/${manualId}/worklogs`,
    });
    expect(worklogsAgain.json().items).toHaveLength(1);

    const runs = await getRuns(manualId);
    expect(runs.json().items).toHaveLength(1);
    expect(runs.json().items[0]).toMatchObject({
      status: 'succeeded',
      sessionId: 'ses_tool',
      summary: '已修复',
    });

    const missing = await app.inject({
      method: 'POST',
      url: '/api/bridge/tasks/99999/start',
      headers: AUTH,
      payload: {},
    });
    expect(missing.statusCode).toBe(404);
    const missingComplete = await app.inject({
      method: 'POST',
      url: '/api/bridge/tasks/99999/complete',
      headers: AUTH,
      payload: {},
    });
    expect(missingComplete.statusCode).toBe(404);
    const missingRuns = await getRuns(99999);
    expect(missingRuns.statusCode).toBe(404);
    expect(missingRuns.headers['content-type']).toContain('application/problem+json');
  });

  it('supports creating, partially updating and listing runs through bridge endpoints', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/bridge/tasks',
      headers: AUTH,
      payload: {
        title: '  MCP 创建的任务  ',
        description: '  来自 MCP  ',
        priority: 'High',
        startDate: '2026-12-01',
        dueDate: '2026-12-31',
      },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toMatchObject({
      id: 1,
      title: 'MCP 创建的任务',
      description: '来自 MCP',
      status: 'Todo',
      previousStatus: null,
      priority: 'High',
      startDate: '2026-12-01',
      dueDate: '2026-12-31',
      source: 'manual',
      project: null,
      activeDetail: null,
    });

    const started = await app.inject({
      method: 'PATCH',
      url: '/api/bridge/tasks/1',
      headers: AUTH,
      payload: { status: 'InProgress' },
    });
    expect(started.statusCode).toBe(200);
    expect(started.json()).toMatchObject({ status: 'InProgress', previousStatus: null });

    const edited = await app.inject({
      method: 'PATCH',
      url: '/api/bridge/tasks/1',
      headers: AUTH,
      payload: {
        title: '改名后的任务',
        description: '   ',
        status: 'Todo',
        priority: 'Low',
        startDate: '2026-12-02',
        dueDate: null,
      },
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json()).toMatchObject({
      title: '改名后的任务',
      description: null,
      status: 'Todo',
      previousStatus: null,
      priority: 'Low',
      startDate: '2026-12-02',
      dueDate: null,
    });

    // PATCH 未传 startDate 时保持原值。
    const untouched = await app.inject({
      method: 'PATCH',
      url: '/api/bridge/tasks/1',
      headers: AUTH,
      payload: { title: '再改一次' },
    });
    expect(untouched.statusCode).toBe(200);
    expect(untouched.json().startDate).toBe('2026-12-02');

    const completed = await app.inject({
      method: 'POST',
      url: '/api/bridge/tasks/1/complete',
      headers: AUTH,
      payload: { summary: '已完成' },
    });
    expect(completed.json()).toMatchObject({
      status: 'Done',
      previousStatus: 'Todo',
      activeDetail: null,
    });
    const runs = await app.inject({
      method: 'GET',
      url: '/api/bridge/tasks/1/runs',
      headers: AUTH,
    });
    expect(runs.statusCode).toBe(200);
    expect(runs.json().items).toHaveLength(1);
    expect(runs.json().items[0]).toMatchObject({ status: 'succeeded', summary: '已完成' });

    const invalid = await app.inject({
      method: 'PATCH',
      url: '/api/bridge/tasks/1',
      headers: AUTH,
      payload: { status: 'Unknown' },
    });
    expect(invalid.statusCode).toBe(400);
    const missingUpdate = await app.inject({
      method: 'PATCH',
      url: '/api/bridge/tasks/99999',
      headers: AUTH,
      payload: { status: 'Done' },
    });
    expect(missingUpdate.statusCode).toBe(404);
    const missingRuns = await app.inject({
      method: 'GET',
      url: '/api/bridge/tasks/99999/runs',
      headers: AUTH,
    });
    expect(missingRuns.statusCode).toBe(404);
  });
});
