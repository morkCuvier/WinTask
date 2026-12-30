import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';

vi.mock('../src/summaryRequester.js', () => ({
  requestOpenCodeSummary: vi.fn(),
}));

import { requestOpenCodeSummary } from '../src/summaryRequester.js';
import { buildApp } from '../src/server.js';
import { closeDb, db } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';

const mockedRequest = vi.mocked(requestOpenCodeSummary);
const AUTH = { authorization: 'Bearer test-bridge-token' };

describe('POST /api/tasks/:id/request-summary', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    await runMigrations();
    app = await buildApp();
  });

  beforeEach(() => {
    mockedRequest.mockReset();
    db.run(sql`DELETE FROM task_worklogs`);
    db.run(sql`DELETE FROM task_runs`);
    db.run(sql`DELETE FROM tasks`);
    db.run(sql`DELETE FROM sqlite_sequence WHERE name IN ('tasks', 'task_runs', 'task_worklogs')`);
  });

  afterAll(async () => {
    await app.close();
    await closeDb();
  });

  it('accepts only OpenCode tasks and maps requester failures to ProblemDetails', async () => {
    const manual = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      payload: { title: '手动任务' },
    });
    const manualId = manual.json().id as number;
    const manualSummary = await app.inject({
      method: 'POST',
      url: `/api/tasks/${manualId}/request-summary`,
    });
    expect(manualSummary.statusCode).toBe(400);
    expect(manualSummary.json()).toEqual({
      title: '仅 OpenCode 任务支持请求会话总结',
      status: 400,
    });
    expect(mockedRequest).not.toHaveBeenCalled();

    const missing = await app.inject({ method: 'POST', url: '/api/tasks/99999/request-summary' });
    expect(missing.statusCode).toBe(404);

    const opencode = await app.inject({
      method: 'PUT',
      url: '/api/bridge/opencode/sessions/ses_req',
      headers: AUTH,
      payload: { title: 'OpenCode 任务 · 项目', status: 'Done' },
    });
    const opencodeId = opencode.json().id as number;

    mockedRequest.mockResolvedValueOnce({ ok: true });
    const accepted = await app.inject({
      method: 'POST',
      url: `/api/tasks/${opencodeId}/request-summary`,
    });
    expect(accepted.statusCode).toBe(202);
    expect(accepted.json()).toEqual({ accepted: true });
    expect(mockedRequest).toHaveBeenCalledWith('ses_req', { taskId: opencodeId });

    mockedRequest.mockResolvedValueOnce({ ok: false, error: '未找到 OpenCode CLI' });
    const failed = await app.inject({
      method: 'POST',
      url: `/api/tasks/${opencodeId}/request-summary`,
    });
    expect(failed.statusCode).toBe(502);
    expect(failed.headers['content-type']).toContain('application/problem+json');
    expect(failed.json()).toEqual({ title: '未找到 OpenCode CLI', status: 502 });
  });
});
