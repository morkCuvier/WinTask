import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  bridgeRequest,
  buildFallbackSummary,
  buildSummaryPrompt,
  collectSessionMaterial,
  createWintaskPlugin,
  extractGeneratedText,
  formatTaskTitle,
  isOwnLocation,
  isUsableSessionTitle,
  parseBridgeInfo,
  parseSummaryJson,
  parseSummaryTaskId,
  projectNameFrom,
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

function createFakeCtx(events = [], options = {}, sessionApi = {}) {
  const hooks = {};
  const tools = [];
  const commands = [];
  const generatedPrompts = [];
  let namespace = null;
  const ctx = {
    options,
    location: sessionApi.location,
    session: {
      hook: async (name, callback) => {
        hooks[name] = callback;
        return { dispose() {} };
      },
      context: async () => sessionApi.context ?? { data: [] },
      get: async () => sessionApi.get ?? { title: '' },
      generate: async (input) => {
        generatedPrompts.push(input);
        return sessionApi.generate ?? { text: '' };
      },
    },
    command: {
      transform: async (callback) => {
        callback({ add: (definition) => commands.push(definition) });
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
  return { ctx, hooks, tools, commands, generatedPrompts, getNamespace: () => namespace };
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
    assert.equal(projectNameFrom({ location: { directory: 'D:/code/WinTask' } }, ctx), 'WinTask');
    assert.equal(projectNameFrom({}, {}), '');

    assert.equal(
      formatTaskTitle('WinTask', '立即开课模块课程类别逻辑'),
      'WinTask · 立即开课模块课程类别逻辑',
    );
    assert.equal(formatTaskTitle('', '会话标题'), '会话标题');
    assert.equal(formatTaskTitle('WinTask', ''), 'WinTask · OpenCode 任务');
    assert.equal(formatTaskTitle('项目'.repeat(80), '标'.repeat(200)).length, 200);
    assert.equal(isUsableSessionTitle('整理本周周报'), true);
    assert.equal(isUsableSessionTitle('新会话'), false);
    assert.equal(isUsableSessionTitle('New Session'), false);
    assert.equal(isUsableSessionTitle('   '), false);
  });

  it('collects whole-session material, builds prompts and parses model summary JSON', () => {
    const messages = [
      { type: 'user', text: '把租户启停字段补齐' },
      {
        type: 'assistant',
        content: [
          { type: 'tool', name: 'edit' },
          { type: 'text', text: '# 已补齐字段\n修改了迁移与接口并运行测试。' },
          { type: 'tool', name: 'shell' },
          { type: 'tool', name: 'edit' },
        ],
        snapshot: { files: ['apps/api/src/db/schema.ts', 'apps/api/drizzle/0002.sql'] },
      },
      { type: 'user', text: '再整理接口文档' },
      {
        type: 'assistant',
        content: [
          { type: 'tool', name: 'write' },
          { type: 'text', text: '已整理接口文档并补充示例。' },
        ],
        snapshot: { files: ['docs/api.md'] },
      },
    ];
    const material = collectSessionMaterial(messages);
    assert.deepEqual(material.files, [
      'apps/api/src/db/schema.ts',
      'apps/api/drizzle/0002.sql',
      'docs/api.md',
    ]);
    assert.deepEqual(material.tools, [
      { name: 'edit', count: 2 },
      { name: 'shell', count: 1 },
      { name: 'write', count: 1 },
    ]);
    assert.equal(material.messageCount, 2);
    assert.match(material.finalText, /已补齐字段/);
    assert.match(material.finalText, /已整理接口文档/);
    assert.match(material.lastText, /已整理接口文档/);

    const prompt = buildSummaryPrompt({
      sessionTitle: '租户启停功能',
      ...material,
    });
    assert.match(prompt, /只输出一个 JSON 对象/);
    assert.match(prompt, /租户启停功能/);
    assert.match(prompt, /整个会话/);
    assert.match(prompt, /按工作项拆分/);
    assert.match(prompt, /"items":\[/);
    assert.match(prompt, /会话回复摘要（按时间顺序，共 2 条）/);
    assert.doesNotMatch(prompt, /把租户启停字段补齐/);
    assert.doesNotMatch(prompt, /再整理接口文档/);
    assert.match(prompt, /edit×2/);
    assert.match(prompt, /docs\/api\.md/);

    assert.deepEqual(
      parseSummaryJson(
        '```json\n{"items":[{"title":"补齐字段","achieved":"完成补齐","how":"修改迁移","files":["apps/api/src/db/schema.ts"]},{"title":"整理文档","achieved":"补充接口文档"}]}\n```',
      ),
      {
        items: [
          {
            title: '补齐字段',
            achieved: '完成补齐',
            how: '修改迁移',
            files: ['apps/api/src/db/schema.ts'],
          },
          { title: '整理文档', achieved: '补充接口文档', how: null, files: [] },
        ],
      },
    );
    // 兼容旧的单对象格式，并归一化为单个工作项。
    assert.deepEqual(
      parseSummaryJson('说明文字 {"title":"标题","achieved":"实现","how":"方式"} 后缀'),
      { items: [{ title: '标题', achieved: '实现', how: '方式', files: [] }] },
    );
    assert.equal(parseSummaryJson('不是 JSON'), null);
    assert.equal(parseSummaryJson('{}'), null);
    assert.equal(parseSummaryJson('{"items":[]}'), null);
    assert.deepEqual(parseSummaryJson('{"title":"只有标题"}'), {
      items: [{ title: '只有标题', achieved: null, how: null, files: [] }],
    });

    assert.equal(parseSummaryTaskId({ sessionID: 's', prompt: { text: 'taskId=12' } }), 12);
    assert.equal(parseSummaryTaskId({ prompt: { text: '  taskId = 7 ' } }), 7);
    assert.equal(parseSummaryTaskId({ arguments: '8' }), 8);
    assert.equal(parseSummaryTaskId('taskId=3'), 3);
    assert.equal(parseSummaryTaskId({ prompt: { text: '' } }), undefined);
    assert.equal(parseSummaryTaskId('无参数'), undefined);
    assert.equal(parseSummaryTaskId({ prompt: { text: 'taskId=0' } }), undefined);

    assert.equal(extractGeneratedText('纯文本'), '纯文本');
    assert.equal(extractGeneratedText({ text: '对象文本' }), '对象文本');
    assert.equal(
      extractGeneratedText({ content: [{ type: 'text', text: '片段一' }, { type: 'text', text: '片段二' }] }),
      '片段一\n片段二',
    );
    assert.equal(extractGeneratedText(undefined), '');

    const fallback = buildFallbackSummary(material, '租户启停功能', 'OpenCode 会话');
    assert.equal(fallback.items.length, 1);
    assert.equal(fallback.items[0].title, '已整理接口文档并补充示例。');
    assert.match(fallback.items[0].achieved, /已补齐字段/);
    assert.match(fallback.items[0].achieved, /已整理接口文档/);
    assert.match(fallback.items[0].how, /修改文件：apps\/api\/src\/db\/schema\.ts/);
    assert.match(fallback.items[0].how, /使用工具：edit×2、shell×1、write×1/);
    assert.deepEqual(fallback.items[0].files, [
      'apps/api/src/db/schema.ts',
      'apps/api/drizzle/0002.sql',
      'docs/api.md',
    ]);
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
      title: 'OpenCode 任务',
      detail: 'OpenCode 执行中',
    });

    assert.equal(requests[1].method, 'PUT');
    assert.equal(requests[1].url, 'http://127.0.0.1:5999/api/bridge/opencode/sessions/ses_1');
    assert.deepEqual(requests[1].body, {
      title: 'OpenCode 任务',
      activeDetail: '工具执行中',
      status: 'InProgress',
    });

    assert.equal(requests[2].url, 'http://127.0.0.1:5999/api/bridge/opencode/sessions/ses_1/runs/end');
    assert.deepEqual(requests[2].body, {
      runId: 'evt_start_1',
      status: 'failed',
      summary: '模型超时',
      title: 'OpenCode 任务',
    });
    cleanup?.();
  });

  it('handles queued prompts, renames and successful completion without auto summary', async () => {
    const requests = [];
    const fetchImpl = createFakeFetch(requests);
    const { ctx, hooks, generatedPrompts } = createFakeCtx(
      [
        {
          type: 'session.inbox.enqueued',
          location: { directory: 'D:/code/WinTask' },
          data: {
            sessionID: 'ses_2',
            inboxID: 'm1',
            item: { type: 'user', delivery: 'queue', payload: { text: '整理周报' } },
          },
        },
        {
          id: 'evt_2',
          type: 'session.execution.started',
          location: { directory: 'D:/code/WinTask' },
          data: { sessionID: 'ses_2' },
        },
        {
          type: 'session.renamed',
          location: { directory: 'D:/code/WinTask' },
          data: { sessionID: 'ses_2', title: '整理本周周报' },
        },
        {
          type: 'session.execution.succeeded',
          location: { directory: 'D:/code/WinTask' },
          data: { sessionID: 'ses_2' },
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
    hooks.prompt({ sessionID: 'ses_2', prompt: { text: '请把本周工作整理成周报' } });

    await waitFor(() => requests.length >= 4);
    assert.deepEqual(requests[0].body, {
      title: 'WinTask · OpenCode 任务',
      project: 'WinTask',
      status: 'Todo',
      activeDetail: '排队等待执行',
    });
    assert.equal(requests[1].url.endsWith('/runs/start'), true);
    assert.deepEqual(requests[1].body, {
      runId: 'evt_2',
      title: 'WinTask · OpenCode 任务',
      detail: 'OpenCode 执行中',
      project: 'WinTask',
    });
    // 会话自动标题（session.renamed）实时写回任务标题：项目名 · 会话标题。
    assert.equal(requests[2].url, 'http://127.0.0.1:5999/api/bridge/opencode/sessions/ses_2');
    assert.deepEqual(requests[2].body, {
      title: 'WinTask · 整理本周周报',
      project: 'WinTask',
    });
    assert.equal(requests[3].url.endsWith('/runs/end'), true);
    assert.deepEqual(requests[3].body, {
      runId: 'evt_2',
      status: 'succeeded',
      title: 'WinTask · 整理本周周报',
      project: 'WinTask',
    });
    // 标题和请求体里都不出现用户指令原文；执行成功不自动调用模型总结。
    assert.equal(generatedPrompts.length, 0);
    assert.doesNotMatch(JSON.stringify(requests), /整理成周报/);
    cleanup?.();
  });

  it('registers /wintask-summary command and writes the model summary only when invoked', async () => {
    const requests = [];
    const fetchImpl = createFakeFetch(requests, () => ({
      task: { id: 8, title: '补齐租户启停字段' },
      runId: 3,
    }));
    const { ctx, commands, generatedPrompts } = createFakeCtx(
      [],
      { detailThrottleMs: 0 },
      {
        location: { directory: 'D:/code/WinTask' },
        get: { title: '租户启停数据库补齐' },
        context: {
          data: [
            { type: 'user', text: '请把租户启停字段补齐并测试' },
            {
              type: 'assistant',
              content: [
                { type: 'tool', name: 'edit' },
                { type: 'text', text: '# 已补齐租户启停字段\n修改了迁移与接口并运行测试。' },
                { type: 'tool', name: 'shell' },
              ],
              snapshot: { files: ['apps/api/src/db/schema.ts', 'apps/api/drizzle/0002.sql'] },
            },
          ],
        },
        generate: {
          text: '```json\n{"items":[{"title":"补齐租户启停字段","achieved":"补齐数据库字段并验证","how":"修改迁移与接口，运行测试","files":["apps/api/src/db/schema.ts"]},{"title":"整理接口文档","achieved":"补充接口文档与示例","how":"更新 README","files":["README.md"]}]}\n```',
        },
      },
    );
    const plugin = createWintaskPlugin({ fetchImpl, readFile: fakeReadFile });
    const cleanup = await plugin.setup(ctx);

    assert.deepEqual(
      commands.map((command) => command.name),
      ['wintask-summary'],
    );
    assert.equal(generatedPrompts.length, 0);

    // 直接输入 /wintask-summary（无参数）：不传 taskId，写回会话主任务。
    await commands[0].execute({ sessionID: 'ses_cmd', prompt: { text: '' } });
    assert.equal(generatedPrompts.length, 1);
    assert.equal(generatedPrompts[0].sessionID, 'ses_cmd');
    assert.match(generatedPrompts[0].prompt, /会话回复摘要/);
    assert.match(generatedPrompts[0].prompt, /按工作项拆分/);
    assert.match(generatedPrompts[0].prompt, /apps\/api\/src\/db\/schema\.ts/);
    assert.doesNotMatch(generatedPrompts[0].prompt, /请把租户启停字段补齐并测试/);

    const firstBody = {
      project: 'WinTask',
      items: [
        {
          title: '补齐租户启停字段',
          achieved: '补齐数据库字段并验证',
          how: '修改迁移与接口，运行测试',
          files: ['apps/api/src/db/schema.ts'],
        },
        {
          title: '整理接口文档',
          achieved: '补充接口文档与示例',
          how: '更新 README',
          files: ['README.md'],
        },
      ],
      tools: ['edit×1', 'shell×1'],
    };
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'POST');
    assert.equal(
      requests[0].url,
      'http://127.0.0.1:5999/api/bridge/opencode/sessions/ses_cmd/summary',
    );
    assert.equal(requests[0].authorization, 'Bearer test-token-123');
    assert.deepEqual(requests[0].body, firstBody);
    assert.equal('taskId' in requests[0].body, false);

    // 通过 WinTask 按钮触发（带 taskId=8）：第一项写回指定任务。
    await commands[0].execute({ sessionID: 'ses_cmd', prompt: { text: 'taskId=8' } });
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1].body, { taskId: 8, ...firstBody });
    cleanup?.();
  });

  it('falls back to extracted summary text when the model returns non-JSON', async () => {
    const requests = [];
    const fetchImpl = createFakeFetch(requests, () => ({
      task: { id: 9, title: '已修复登录问题' },
      runId: 4,
    }));
    const { ctx, commands, generatedPrompts } = createFakeCtx(
      [],
      {},
      {
        context: {
          data: [
            { type: 'user', text: '修复登录问题' },
            {
              type: 'assistant',
              content: [{ type: 'text', text: '# 已修复登录问题\n调整了校验逻辑。' }],
              snapshot: { files: ['apps/api/src/routes/auth.ts'] },
            },
          ],
        },
        generate: { text: '模型返回了非 JSON 的说明文字' },
      },
    );
    const plugin = createWintaskPlugin({ fetchImpl, readFile: fakeReadFile });
    const cleanup = await plugin.setup(ctx);
    await commands[0].execute({ sessionID: 'ses_fallback' });

    assert.equal(generatedPrompts.length, 1);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.taskId, undefined);
    assert.equal('project' in requests[0].body, false);
    assert.equal(requests[0].body.items.length, 1);
    assert.equal(requests[0].body.items[0].title, '已修复登录问题');
    assert.match(requests[0].body.items[0].achieved, /已修复登录问题/);
    assert.match(requests[0].body.items[0].how, /修改文件：apps\/api\/src\/routes\/auth\.ts/);
    assert.deepEqual(requests[0].body.items[0].files, ['apps/api/src/routes/auth.ts']);
    assert.deepEqual(requests[0].body.tools, []);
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
    assert.deepEqual(requests[3].body, {
      summary: '已修复并通过测试',
      sessionId: 'ses_9',
      source: 'opencode-tool',
    });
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
