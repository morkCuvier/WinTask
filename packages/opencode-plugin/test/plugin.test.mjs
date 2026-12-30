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

function createFakeCtx(options = {}, sessionApi = {}) {
  const hooks = {};
  const tools = [];
  const commands = [];
  const generatedPrompts = [];
  let namespace = null;
  let subscribeCalls = 0;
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
      subscribe: () => {
        subscribeCalls += 1;
        return (async function* () {})();
      },
    },
  };
  return {
    ctx,
    hooks,
    tools,
    commands,
    generatedPrompts,
    getNamespace: () => namespace,
    getSubscribeCalls: () => subscribeCalls,
  };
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

  it('derives project names and filters placeholder session titles', () => {
    assert.equal(
      projectNameFrom({ location: { directory: 'D:/code/WinTask' } }, {}),
      'WinTask',
    );
    assert.equal(
      projectNameFrom({}, { location: 'D:/code/TrainPGSQLTanant' }),
      'TrainPGSQLTanant',
    );
    assert.equal(projectNameFrom({}, {}), '');
    assert.equal(isUsableSessionTitle('整理本周周报'), true);
    assert.equal(isUsableSessionTitle('新会话'), false);
    assert.equal(isUsableSessionTitle('New Session'), false);
    assert.equal(isUsableSessionTitle('   '), false);
  });

  it('collects whole-session material, builds dedup prompt and parses model summary JSON', () => {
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
      existingTasks: [
        {
          id: 8,
          title: 'WinTask · 租户启停数据库补齐',
          description: '实现：补齐数据库字段',
          status: 'Done',
          project: 'WinTask',
          worklogs: [
            {
              id: 3,
              title: '补齐字段',
              achieved: '补齐数据库字段并验证',
              how: '修改迁移',
              files: ['apps/api/src/db/schema.ts'],
            },
          ],
        },
      ],
    });
    assert.match(prompt, /只输出一个 JSON 对象/);
    assert.match(prompt, /租户启停功能/);
    assert.match(prompt, /整个会话/);
    assert.match(prompt, /按工作项拆分/);
    assert.match(prompt, /"items":\[/);
    assert.match(prompt, /matchTaskId/);
    assert.match(prompt, /已有任务与工作记录/);
    assert.match(prompt, /任务 #8：WinTask · 租户启停数据库补齐/);
    assert.match(prompt, /记录 #3：补齐字段/);
    assert.match(prompt, /会话回复摘要（按时间顺序，共 2 条）/);
    assert.doesNotMatch(prompt, /把租户启停字段补齐/);
    assert.doesNotMatch(prompt, /再整理接口文档/);
    assert.match(prompt, /edit×2/);
    assert.match(prompt, /docs\/api\.md/);

    assert.deepEqual(
      parseSummaryJson(
        '```json\n{"items":[{"title":"补齐字段","achieved":"完成补齐","how":"修改迁移","files":["apps/api/src/db/schema.ts"],"matchTaskId":8,"matchWorklogId":3},{"title":"整理文档","achieved":"补充接口文档","matchTaskId":0,"matchWorklogId":"x"}]}\n```',
      ),
      {
        items: [
          {
            title: '补齐字段',
            achieved: '完成补齐',
            how: '修改迁移',
            files: ['apps/api/src/db/schema.ts'],
            matchTaskId: 8,
            matchWorklogId: 3,
          },
          {
            title: '整理文档',
            achieved: '补充接口文档',
            how: null,
            files: [],
            matchTaskId: null,
            matchWorklogId: null,
          },
        ],
      },
    );
    // 兼容旧的单对象格式，并归一化为单个工作项。
    assert.deepEqual(
      parseSummaryJson('说明文字 {"title":"标题","achieved":"实现","how":"方式"} 后缀'),
      {
        items: [
          {
            title: '标题',
            achieved: '实现',
            how: '方式',
            files: [],
            matchTaskId: null,
            matchWorklogId: null,
          },
        ],
      },
    );
    assert.equal(parseSummaryJson('不是 JSON'), null);
    assert.equal(parseSummaryJson('{}'), null);
    assert.equal(parseSummaryJson('{"items":[]}'), null);
    assert.deepEqual(parseSummaryJson('{"title":"只有标题"}'), {
      items: [
        {
          title: '只有标题',
          achieved: null,
          how: null,
          files: [],
          matchTaskId: null,
          matchWorklogId: null,
        },
      ],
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
  it('does not subscribe to OpenCode events or write WinTask in real time', async () => {
    const requests = [];
    const { ctx, hooks, getSubscribeCalls } = createFakeCtx(
      {},
      { location: { directory: 'D:/code/WinTask' } },
    );
    const plugin = createWintaskPlugin({
      fetchImpl: createFakeFetch(requests),
      readFile: fakeReadFile,
    });
    const cleanup = await plugin.setup(ctx);

    assert.equal(getSubscribeCalls(), 0);
    assert.deepEqual(Object.keys(hooks), []);
    assert.equal(requests.length, 0);
    cleanup?.();
  });

  it('registers /wintask-summary, queries dedup context and writes matched items only when invoked', async () => {
    const requests = [];
    const fetchImpl = createFakeFetch(requests, (url) => {
      if (url.includes('/summary-context')) {
        return {
          items: [
            {
              id: 8,
              title: 'WinTask · 租户启停数据库补齐',
              description: '实现：补齐数据库字段并验证',
              status: 'Done',
              project: 'WinTask',
              worklogs: [
                {
                  id: 3,
                  title: '补齐字段',
                  achieved: '补齐数据库字段并验证',
                  how: '修改迁移',
                  files: ['apps/api/src/db/schema.ts'],
                },
              ],
            },
          ],
        };
      }
      if (url.endsWith('/summary')) {
        return { task: { id: 8 }, worklog: { id: 3 }, tasks: [], worklogs: [], results: [] };
      }
      return {};
    });
    const { ctx, commands, generatedPrompts } = createFakeCtx(
      {},
      {
        location: { directory: 'D:/code/WinTask' },
        get: {
          title: '租户启停数据库补齐',
          location: { directory: 'D:/code/WinTask' },
        },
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
          text: '```json\n{"items":[{"title":"补齐租户启停字段","achieved":"补齐数据库字段并验证","how":"修改迁移与接口，运行测试","files":["apps/api/src/db/schema.ts"],"matchTaskId":8,"matchWorklogId":3},{"title":"整理接口文档","achieved":"补充接口文档与示例","how":"更新 README","files":["README.md"]}]}\n```',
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

    // 直接输入 /wintask-summary（无参数）：不传 taskId，先查同项目上下文再总结写入。
    await commands[0].execute({ sessionID: 'ses_cmd', prompt: { text: '' } });
    assert.equal(generatedPrompts.length, 1);
    assert.equal(generatedPrompts[0].sessionID, 'ses_cmd');
    assert.match(generatedPrompts[0].prompt, /已有任务与工作记录/);
    assert.match(generatedPrompts[0].prompt, /任务 #8：WinTask · 租户启停数据库补齐/);
    assert.match(generatedPrompts[0].prompt, /记录 #3：补齐字段/);
    assert.match(generatedPrompts[0].prompt, /matchTaskId/);
    assert.match(generatedPrompts[0].prompt, /会话回复摘要/);
    assert.match(generatedPrompts[0].prompt, /apps\/api\/src\/db\/schema\.ts/);
    assert.doesNotMatch(generatedPrompts[0].prompt, /请把租户启停字段补齐并测试/);

    const expectedItems = [
      {
        title: '补齐租户启停字段',
        achieved: '补齐数据库字段并验证',
        how: '修改迁移与接口，运行测试',
        files: ['apps/api/src/db/schema.ts'],
        matchTaskId: 8,
        matchWorklogId: 3,
      },
      {
        title: '整理接口文档',
        achieved: '补充接口文档与示例',
        how: '更新 README',
        files: ['README.md'],
      },
    ];
    assert.equal(requests.length, 2);
    assert.equal(requests[0].method, 'GET');
    assert.equal(
      requests[0].url,
      'http://127.0.0.1:5999/api/bridge/opencode/sessions/ses_cmd/summary-context?project=WinTask',
    );
    assert.equal(requests[0].authorization, 'Bearer test-token-123');
    assert.equal(requests[1].method, 'POST');
    assert.equal(
      requests[1].url,
      'http://127.0.0.1:5999/api/bridge/opencode/sessions/ses_cmd/summary',
    );
    assert.equal(requests[1].authorization, 'Bearer test-token-123');
    assert.deepEqual(requests[1].body, {
      project: 'WinTask',
      sessionTitle: '租户启停数据库补齐',
      items: expectedItems,
      tools: ['edit×1', 'shell×1'],
    });
    assert.equal('taskId' in requests[1].body, false);

    // 通过 WinTask 按钮触发（带 taskId=8）：透传任务编号。
    await commands[0].execute({ sessionID: 'ses_cmd', prompt: { text: 'taskId=8' } });
    assert.equal(requests.length, 4);
    assert.equal(requests[2].method, 'GET');
    assert.equal(requests[3].method, 'POST');
    assert.deepEqual(requests[3].body, {
      taskId: 8,
      project: 'WinTask',
      sessionTitle: '租户启停数据库补齐',
      items: expectedItems,
      tools: ['edit×1', 'shell×1'],
    });
    cleanup?.();
  });

  it('falls back to extracted summary text when the model returns non-JSON', async () => {
    const requests = [];
    const fetchImpl = createFakeFetch(requests, (url) => {
      if (url.includes('/summary-context')) {
        return {};
      }
      if (url.endsWith('/summary')) {
        return { task: { id: 9, title: '已修复登录问题' } };
      }
      return {};
    });
    const { ctx, commands, generatedPrompts } = createFakeCtx(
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
    await commands[0].execute({ sessionID: 'ses_fallback', prompt: { text: '' } });

    assert.equal(generatedPrompts.length, 1);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].method, 'GET');
    assert.equal(
      requests[0].url,
      'http://127.0.0.1:5999/api/bridge/opencode/sessions/ses_fallback/summary-context',
    );
    assert.equal(requests[1].method, 'POST');
    const body = requests[1].body;
    assert.equal('taskId' in body, false);
    assert.equal('project' in body, false);
    assert.equal('sessionTitle' in body, false);
    assert.equal(body.items.length, 1);
    assert.equal(body.items[0].title, '已修复登录问题');
    assert.match(body.items[0].achieved, /已修复登录问题/);
    assert.match(body.items[0].how, /修改文件：apps\/api\/src\/routes\/auth\.ts/);
    assert.deepEqual(body.items[0].files, ['apps/api/src/routes/auth.ts']);
    assert.equal(body.items[0].matchTaskId, undefined);
    assert.deepEqual(body.tools, []);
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
    const { ctx, tools, getNamespace } = createFakeCtx({});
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
    const { ctx, tools } = createFakeCtx({});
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
