import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  SERVER_NAME,
  createMcpHandler,
  parseBridgeInfo,
  resolveBridgeFile,
} from '../server.js';

const BRIDGE_RAW = JSON.stringify({
  version: 1,
  port: 5999,
  baseUrl: 'http://127.0.0.1:5999',
  token: 'test-token-123',
});

const TASK = {
  id: 5,
  title: '手动待办',
  description: null,
  status: 'Todo',
  previousStatus: null,
  priority: 'High',
  startDate: '2026-12-20',
  dueDate: '2026-12-31',
  completedDate: null,
  source: 'manual',
  activeDetail: null,
};

function createFakeFetch(requests, responder) {
  return async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const entry = { url, method: init.method, body, authorization: init.headers?.authorization };
    requests.push(entry);
    const data = responder(entry);
    return { ok: true, status: 200, json: async () => data };
  };
}

function toolText(response) {
  assert.equal(response.error, undefined, JSON.stringify(response.error));
  return response.result.content[0].text;
}

describe('MCP helpers', () => {
  it('validates bridge info and resolves bridge file', () => {
    assert.deepEqual(parseBridgeInfo(BRIDGE_RAW), {
      baseUrl: 'http://127.0.0.1:5999',
      port: 5999,
      token: 'test-token-123',
    });
    assert.equal(parseBridgeInfo('bad'), null);
    assert.equal(parseBridgeInfo({ port: 5999, token: 'short' }), null);
    const external = parseBridgeInfo({
      port: 5999,
      token: 'test-token-123',
      baseUrl: 'http://evil.example:5999',
    });
    assert.equal(external.baseUrl, 'http://127.0.0.1:5999');
    assert.equal(
      resolveBridgeFile({ WINTASK_BRIDGE_FILE: 'C:/x/bridge.json', APPDATA: 'C:/Roaming' }),
      path.resolve('C:/x/bridge.json'),
    );
    assert.match(
      resolveBridgeFile({ APPDATA: 'C:/Roaming' }),
      /Roaming[\\/]com\.wintask\.app[\\/]bridge\.json$/,
    );
  });
});

describe('MCP protocol', () => {
  it('handles initialize, notification, ping and tools/list', async () => {
    const handler = createMcpHandler({ env: {}, readFile: () => BRIDGE_RAW });
    const initialized = await handler({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'claude-code', version: '1.0.0' },
      },
    });
    assert.equal(initialized.id, 1);
    assert.equal(initialized.result.protocolVersion, '2025-03-26');
    assert.deepEqual(initialized.result.serverInfo, { name: SERVER_NAME, version: '0.1.0' });
    assert.deepEqual(initialized.result.capabilities, { tools: { listChanged: false } });

    const notification = await handler({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    assert.equal(notification, null);

    const ping = await handler({ jsonrpc: '2.0', id: 2, method: 'ping' });
    assert.deepEqual(ping.result, {});

    const listed = await handler({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    assert.deepEqual(
      listed.result.tools.map((tool) => tool.name),
      [
        'wintask_list_tasks',
        'wintask_create_task',
        'wintask_update_task',
        'wintask_complete_task',
        'wintask_get_task_runs',
      ],
    );
    const createTool = listed.result.tools.find((tool) => tool.name === 'wintask_create_task');
    assert.deepEqual(createTool.inputSchema.required, ['title']);

    const unknownMethod = await handler({ jsonrpc: '2.0', id: 4, method: 'unknown/method' });
    assert.equal(unknownMethod.error.code, -32601);
    const unknownTool = await handler({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'nope', arguments: {} },
    });
    assert.equal(unknownTool.error.code, -32602);
  });

  it('calls bridge task endpoints for all five tools', async () => {
    const requests = [];
    const fetchImpl = createFakeFetch(requests, ({ url, method }) => {
      if (url.includes('/api/bridge/tasks?') && method === 'GET') {
        return { items: [TASK] };
      }
      if (url.endsWith('/api/bridge/tasks') && method === 'POST') {
        return { ...TASK, id: 6, title: '新任务', priority: 'Medium', dueDate: null };
      }
      if (url.endsWith('/api/bridge/tasks/5') && method === 'PATCH') {
        return { ...TASK, title: '改名任务', status: 'InProgress' };
      }
      if (url.endsWith('/api/bridge/tasks/5/complete')) {
        return { ...TASK, status: 'Done' };
      }
      if (url.endsWith('/api/bridge/tasks/5/runs')) {
        return {
          items: [
            {
              id: 2,
              taskId: 5,
              status: 'succeeded',
              sessionId: 'mcp:claude-code',
              summary: '完成了',
              startedAt: '2026-12-29T01:00:00.000Z',
              endedAt: '2026-12-29T01:00:02.500Z',
            },
            {
              id: 1,
              taskId: 5,
              status: 'failed',
              sessionId: null,
              summary: '失败了',
              startedAt: '2026-12-29T00:00:00.000Z',
              endedAt: null,
            },
          ],
        };
      }
      throw new Error(`unexpected request ${method} ${url}`);
    });
    const handler = createMcpHandler({ env: {}, readFile: () => BRIDGE_RAW, fetchImpl });
    await handler({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-code' } },
    });

    let id = 10;
    const call = (name, args) =>
      handler({
        jsonrpc: '2.0',
        id: (id += 1),
        method: 'tools/call',
        params: { name, arguments: args },
      });

    const listed = await call('wintask_list_tasks', { status: 'Todo', limit: 5, q: '待办' });
    assert.match(toolText(listed), /#5 \[待办\] 手动待办/);
    assert.match(toolText(listed), /开始 2026-12-20/);
    assert.match(toolText(listed), /截止 2026-12-31/);
    assert.match(toolText(listed), /高优先级/);
    assert.equal(requests[0].method, 'GET');
    assert.match(requests[0].url, /\/api\/bridge\/tasks\?status=Todo&q=.+&limit=5$/);
    assert.equal(requests[0].authorization, 'Bearer test-token-123');

    const created = await call('wintask_create_task', {
      title: '新任务',
      priority: 'Medium',
      startDate: '2026-12-30',
      dueDate: null,
    });
    assert.equal(toolText(created), '已创建任务 #6：新任务（状态：待办）');
    assert.equal(requests[1].method, 'POST');
    assert.equal(requests[1].url, 'http://127.0.0.1:5999/api/bridge/tasks');
    assert.deepEqual(requests[1].body, {
      title: '新任务',
      priority: 'Medium',
      startDate: '2026-12-30',
      dueDate: null,
    });

    const updated = await call('wintask_update_task', {
      id: 5,
      title: '改名任务',
      status: 'InProgress',
      startDate: '2026-12-21',
    });
    assert.equal(toolText(updated), '已更新任务 #5：改名任务（状态：进行中）');
    assert.equal(requests[2].method, 'PATCH');
    assert.equal(requests[2].url, 'http://127.0.0.1:5999/api/bridge/tasks/5');
    assert.deepEqual(requests[2].body, {
      title: '改名任务',
      status: 'InProgress',
      startDate: '2026-12-21',
    });

    const completed = await call('wintask_complete_task', { id: 5, summary: '完成了' });
    assert.equal(toolText(completed), '已完成任务 #5：手动待办');
    assert.equal(requests[3].method, 'POST');
    assert.equal(requests[3].url, 'http://127.0.0.1:5999/api/bridge/tasks/5/complete');
    assert.deepEqual(requests[3].body, {
      summary: '完成了',
      sessionId: 'mcp:claude-code',
      source: 'mcp',
    });

    const runs = await call('wintask_get_task_runs', { id: 5 });
    const runText = toolText(runs);
    assert.match(runText, /任务 #5 执行记录/);
    assert.match(runText, /\[成功\].*耗时 2\.5 s.*摘要：完成了.*会话：mcp:claude-code/);
    assert.match(runText, /\[失败\].*摘要：失败了/);
    assert.equal(requests[4].url, 'http://127.0.0.1:5999/api/bridge/tasks/5/runs');

    const emptyUpdate = await call('wintask_update_task', { id: 5 });
    assert.equal(emptyUpdate.result.isError, true);
    assert.match(emptyUpdate.result.content[0].text, /至少需要提供一个要修改的字段/);
    const badId = await call('wintask_complete_task', { id: 0 });
    assert.equal(badId.result.isError, true);
  });

  it('returns friendly tool errors when WinTask is not running', async () => {
    const handler = createMcpHandler({
      env: {},
      readFile: () => {
        throw new Error('ENOENT');
      },
      fetchImpl: async () => {
        throw new Error('should not fetch');
      },
    });
    const response = await handler({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'wintask_list_tasks', arguments: {} },
    });
    assert.equal(response.result.isError, true);
    assert.match(response.result.content[0].text, /无法读取 WinTask 任务：未找到 WinTask 桥接信息/);
  });
});

describe('MCP stdio entrypoint', () => {
  it('responds with one JSON-RPC line per request and exits on stdin close', async () => {
    const entry = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '..',
      'index.js',
    );
    const child = spawn(process.execPath, [entry], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        WINTASK_BRIDGE_FILE: path.join(os.tmpdir(), 'wintask-mcp-missing-bridge.json'),
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });

    const messages = [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' },
        },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'ping' },
    ];
    child.stdin.write(`${messages.map((item) => JSON.stringify(item)).join('\n')}\n`);
    child.stdin.end();

    const exitCode = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('stdio server did not exit in time'));
      }, 5000);
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });

    assert.equal(exitCode, 0, `stderr: ${stderr}`);
    const lines = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    assert.equal(lines.length, 3, `stdout: ${stdout}`);
    const responses = lines.map((line) => JSON.parse(line));
    assert.equal(responses[0].id, 1);
    assert.equal(responses[0].result.protocolVersion, '2025-11-25');
    assert.equal(responses[1].id, 2);
    assert.equal(responses[1].result.tools.length, 5);
    assert.deepEqual(responses[2], { jsonrpc: '2.0', id: 3, result: {} });
  });
});
