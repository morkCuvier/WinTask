import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  bridgeRequest,
  createWintaskPlugin,
  isOwnLocation,
  parseBridgeInfo,
  resolveBridgeFile,
  toTaskTitle,
  truncateText,
} from '../index.js';

const BRIDGE_RAW = JSON.stringify({
  version: 1,
  port: 5999,
  baseUrl: 'http://127.0.0.1:5999',
  token: 'test-token-123',
});

const fakeReadFile = () => BRIDGE_RAW;

function createFakeCtx(events = [], options = {}) {
  const hooks = {};
  const tools = [];
  let namespace = null;
  const ctx = {
    options,
    session: {
      hook: async (name, callback) => {
        hooks[name] = callback;
        return { dispose() {} };
      },
    },
    tool: {
      hook: async (name, callback) => {
        hooks[`tool:${name}`] = callback;
        return { dispose() {} };
      },
      transform: async (callback) => {
        callback({
          namespace: (ns) => {
            namespace = ns;
          },
          add: (definition) => tools.push(definition),
        });
        return { dispose() {} };
      },
    },
    event: {
      subscribe: ({ signal }) =>
        (async function* () {
          // 留出时间让测试在事件到达前注册 prompt hook。
          await new Promise((resolve) => setTimeout(resolve, 10));
          for (const event of events) {
            yield event;
          }
          await new Promise((resolve) => {
            if (signal.aborted) {
              resolve();
            } else {
              signal.addEventListener('abort', resolve, { once: true });
            }
          });
        })(),
    },
  };
  return { ctx, hooks, tools, getNamespace: () => namespace };
}

function createFakeFetch(requests, responseFor = () => ({})) {
  return async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    requests.push({
      url,
      method: init.method,
      body,
      authorization: init.headers?.authorization,
    });
    const data = responseFor(url, init, body);
    return { ok: true, status: 200, json: async () => data };
  };
}

async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('waitFor timeout');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('plugin helpers', () => {
  it('extracts task titles from prompt text', () => {
    assert.equal(toTaskTitle('# 修复登录\n细节'), '修复登录');
    assert.equal(toTaskTitle('\n\n- 整理文档  '), '整理文档');
    assert.equal(toTaskTitle('   '), 'OpenCode 会话');
    assert.equal(toTaskTitle(undefined), 'OpenCode 会话');
    assert.equal(toTaskTitle('a'.repeat(250)).length, 200);
  });

  it('validates bridge info and only allows loopback base URLs', () => {
    assert.deepEqual(parseBridgeInfo(BRIDGE_RAW), {
      baseUrl: 'http://127.0.0.1:5999',
      port: 5999,
      token: 'test-token-123',
    });
    assert.equal(parseBridgeInfo('not json'), null);
    assert.equal(parseBridgeInfo({ port: 0, token: 'test-token-123' }), null);
    assert.equal(parseBridgeInfo({ port: 5999, token: 'short' }), null);
    const external = parseBridgeInfo({
      port: 5999,
      token: 'test-token-123',
      baseUrl: 'http://evil.example:5999',
    });
    assert.equal(external.baseUrl, 'http://127.0.0.1:5999');
  });

  it('resolves bridge file from options, env or APPDATA', () => {
    assert.equal(
      resolveBridgeFile({ bridgeFile: 'D:/tmp/bridge.json' }, { APPDATA: 'C:/Users/x/AppData/Roaming' }),
      path.resolve('D:/tmp/bridge.json'),
    );
    assert.equal(
      resolveBridgeFile({}, { WINTASK_BRIDGE_FILE: 'C:/x/b.json', APPDATA: 'C:/Roaming' }),
      path.resolve('C:/x/b.json'),
    );
    assert.match(
      resolveBridgeFile({}, { APPDATA: 'C:/Roaming' }),
      /Roaming[\\/]com\.wintask\.app[\\/]bridge\.json$/,
    );
  });

  it('returns failure when bridge file is missing', async () => {
    const result = await bridgeRequest(
      'missing.json',
      'GET',
      '/api/bridge/tasks',
      undefined,
      { readFile: () => { throw new Error('ENOENT'); }, fetchImpl: async () => { throw new Error('should not fetch'); } },
    );
    assert.equal(result.ok, false);
    assert.match(result.error, /未找到 WinTask/);
  });

  it('truncates long text', () => {
    assert.equal(truncateText('  abc  ', 10), 'abc');
    assert.equal(truncateText('12345', 3), '123');
    assert.equal(truncateText('   ', 10), null);
    assert.equal(truncateText(undefined, 10), null);
  });

  it('only processes events from the plugin instance location', () => {
    const ctx = { location: { directory: 'D:/container/WinTask' } };
    assert.equal(
      isOwnLocation({ location: { directory: 'd:\\container\\wintask' } }, ctx),
      true,
    );
    assert.equal(
      isOwnLocation({ location: { directory: 'C:/Users/x/AppData/Local/Temp/opencode' } }, ctx),
      false,
    );
    // 事件或上下文没有 location 时不丢弃，交给后续状态判断兜底。
    assert.equal(isOwnLocation({ type: 'session.idle' }, ctx), true);
    assert.equal(isOwnLocation({ location: { directory: 'C:/x' } }, {}), true);
  });
});

describe('plugin runtime', () => {
  it('syncs execution events to bridge API with auth token', async () => {
    const requests = [];
    const fetchImpl = createFakeFetch(requests);
    const { ctx, hooks } = createFakeCtx(
      [
        { id: 'evt_start_1', type: 'session.execution.started', data: { sessionID: 'ses_1' } },
        { type: 'session.tool.called', data: { sessionID: 'ses_1', id: 'read', input: {} } },
        {
          type: 'session.execution.failed',
          data: { sessionID: 'ses_1', error: { type: 'provider', message: '模型超时' } },
        },
      ],
      { detailThrottleMs: 0 },
    );
    const plugin = createWintaskPlugin({
      fetchImpl,
      readFile: fakeReadFile,
      makeRunId: () => 'run-fixed',
      now: () => 1000,
    });
    const cleanup = await plugin.setup(ctx);
    hooks.prompt({ sessionID: 'ses_1', prompt: { text: '# 修复登录\n先复现问题' } });

    await waitFor(() => requests.length >= 3);
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].url, 'http://127.0.0.1:5999/api/bridge/opencode/sessions/ses_1/runs/start');
    assert.equal(requests[0].authorization, 'Bearer test-token-123');
    assert.deepEqual(requests[0].body, {
      runId: 'evt_start_1',
      title: '修复登录',
      detail: 'OpenCode 执行中',
    });

    assert.equal(requests[1].method, 'PUT');
    assert.equal(requests[1].url, 'http://127.0.0.1:5999/api/bridge/opencode/sessions/ses_1');
    assert.deepEqual(requests[1].body, {
      activeDetail: '工具执行中',
      status: 'InProgress',
      title: '修复登录',
    });

    assert.equal(requests[2].url, 'http://127.0.0.1:5999/api/bridge/opencode/sessions/ses_1/runs/end');
    assert.deepEqual(requests[2].body, {
      runId: 'evt_start_1',
      status: 'failed',
      summary: '模型超时',
    });
    cleanup?.();
  });

  it('handles queued prompts, renames and successful completion', async () => {
    const requests = [];
    const fetchImpl = createFakeFetch(requests);
    const { ctx, hooks } = createFakeCtx(
      [
        { type: 'session.inbox.enqueued', data: { sessionID: 'ses_2', inboxID: 'm1', item: { type: 'user', delivery: 'queue', payload: { text: '整理周报' } } } },
        { type: 'session.execution.started', data: { sessionID: 'ses_2' } },
        { type: 'session.renamed', data: { sessionID: 'ses_2', title: '整理本周周报' } },
        { type: 'session.execution.succeeded', data: { sessionID: 'ses_2' } },
      ],
      { detailThrottleMs: 0 },
    );
    let counter = 0;
    const plugin = createWintaskPlugin({
      fetchImpl,
      readFile: fakeReadFile,
      makeRunId: () => `run-${(counter += 1)}`,
      now: () => 1000,
    });
    const cleanup = await plugin.setup(ctx);

    await waitFor(() => requests.length >= 4);
    assert.deepEqual(requests[0].body, { title: '整理周报', status: 'Todo', activeDetail: '排队等待执行' });
    assert.equal(requests[1].url.endsWith('/runs/start'), true);
    assert.equal(requests[1].body.title, '整理周报');
    assert.equal(requests[2].url.endsWith('/sessions/ses_2'), true);
    assert.deepEqual(requests[2].body, { title: '整理本周周报' });
    assert.equal(requests[3].url.endsWith('/runs/end'), true);
    assert.deepEqual(requests[3].body, { runId: 'run-1', status: 'succeeded' });
    cleanup?.();
  });

  it('registers wintask tools that call the bridge task endpoints', async () => {
    const requests = [];
    const fetchImpl = createFakeFetch(requests, (url) => {
      if (url.includes('/api/bridge/tasks') && !url.includes('/start') && !url.includes('/complete')) {
        return {
          items: [
            {
              id: 5,
              title: '手动待办',
              status: 'Todo',
              priority: 'High',
              dueDate: '2026-12-31',
              activeDetail: null,
            },
          ],
        };
      }
      if (url.endsWith('/start')) {
        return { id: 5, title: '手动待办', status: 'InProgress' };
      }
      if (url.endsWith('/complete')) {
        return { id: 5, title: '手动待办', status: 'Done' };
      }
      return {};
    });
    const { ctx, tools, getNamespace } = createFakeCtx([]);
    const plugin = createWintaskPlugin({ fetchImpl, readFile: fakeReadFile });
    const cleanup = await plugin.setup(ctx);

    assert.deepEqual(getNamespace(), {
      name: 'wintask',
      description: 'WinTask 桌面任务清单（待办 / 进行中 / 已完成）',
    });
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ['list_tasks', 'start_task', 'complete_task'],
    );
    const [listTool, startTool, completeTool] = tools;

    const listed = await listTool.execute({});
    assert.match(listed.content, /#5 \[待办\] 手动待办/);
    assert.match(requests[0].url, /status=Todo&status=InProgress&limit=20$/);
    assert.equal(requests[0].authorization, 'Bearer test-token-123');

    await listTool.execute({ status: 'all', limit: 3 });
    assert.match(requests[1].url, /\/api\/bridge\/tasks\?limit=3$/);

    const started = await startTool.execute({ id: 5 });
    assert.equal(requests[2].url, 'http://127.0.0.1:5999/api/bridge/tasks/5/start');
    assert.deepEqual(requests[2].body, { detail: 'OpenCode 处理中' });
    assert.match(started.content, /已开始任务 #5/);

    const completed = await completeTool.execute(
      { id: 5, summary: '已修复并通过测试' },
      { sessionID: 'ses_9' },
    );
    assert.equal(requests[3].url, 'http://127.0.0.1:5999/api/bridge/tasks/5/complete');
    assert.deepEqual(requests[3].body, { summary: '已修复并通过测试', sessionId: 'ses_9' });
    assert.match(completed.content, /已完成任务 #5/);
    cleanup?.();
  });

  it('reports a friendly message when WinTask is not running', async () => {
    const { ctx, tools } = createFakeCtx([]);
    const plugin = createWintaskPlugin({
      fetchImpl: async () => {
        throw new Error('should not fetch');
      },
      readFile: () => {
        throw new Error('ENOENT');
      },
    });
    const cleanup = await plugin.setup(ctx);
    const listed = await tools[0].execute({});
    assert.match(listed.content, /无法读取 WinTask 任务/);
    cleanup?.();
  });
});
