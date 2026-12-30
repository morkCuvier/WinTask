// WinTask MCP 服务核心：MCP stdio JSON-RPC（零依赖）与 5 个任务工具。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

export const SERVER_NAME = 'wintask';
export const SERVER_VERSION = '0.1.0';
export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const REQUEST_TIMEOUT_MS = 4000;

const STATUS_LABELS = { Todo: '待办', InProgress: '进行中', Done: '已完成' };
const RUN_STATUS_LABELS = {
  running: '执行中',
  succeeded: '成功',
  failed: '失败',
  interrupted: '已中断',
};

export function defaultBridgeFile(env = process.env) {
  if (env.APPDATA) {
    return path.join(env.APPDATA, 'com.wintask.app', 'bridge.json');
  }
  return path.join(os.homedir(), '.config', 'com.wintask.app', 'bridge.json');
}

export function resolveBridgeFile(env = process.env) {
  if (env.WINTASK_BRIDGE_FILE) {
    return path.resolve(env.WINTASK_BRIDGE_FILE);
  }
  return defaultBridgeFile(env);
}

/** 解析并校验 bridge.json；只接受本机回环地址，避免把令牌发到外部主机。 */
export function parseBridgeInfo(raw) {
  let info;
  try {
    info = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
  if (!info || typeof info !== 'object') {
    return null;
  }
  const { token } = info;
  if (typeof token !== 'string' || token.length < 8) {
    return null;
  }
  const port = Number(info.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  const baseUrl =
    typeof info.baseUrl === 'string' && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(info.baseUrl)
      ? info.baseUrl
      : `http://127.0.0.1:${port}`;
  return { baseUrl, port, token };
}

export function readBridgeInfo(file, readFile = fs.readFileSync) {
  try {
    return parseBridgeInfo(readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/** 调用 WinTask 桥接接口；失败返回 { ok: false, error }，不向 MCP 客户端抛异常。 */
export async function callBridge(file, method, apiPath, body, deps = {}) {
  const readFile = deps.readFile ?? fs.readFileSync;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const info = readBridgeInfo(file, readFile);
  if (!info) {
    return { ok: false, error: '未找到 WinTask 桥接信息（WinTask 可能未运行）' };
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, error: '当前运行时不支持 fetch' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const headers = { authorization: `Bearer ${info.token}` };
    let payload;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const response = await fetchImpl(`${info.baseUrl}${apiPath}`, {
      method,
      headers,
      body: payload,
      signal: controller.signal,
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const title = data && typeof data.title === 'string' ? data.title : `HTTP ${response.status}`;
      const fieldErrors =
        data && data.errors && typeof data.errors === 'object'
          ? Object.entries(data.errors)
              .map(([key, list]) => `${key}: ${Array.isArray(list) ? list.join('; ') : String(list)}`)
              .join('；')
          : '';
      return {
        ok: false,
        status: response.status,
        error: fieldErrors ? `${title}（${fieldErrors}）` : title,
      };
    }
    return { ok: true, data };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message || '请求 WinTask 失败' };
  } finally {
    clearTimeout(timer);
  }
}

function buildQuery(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        search.append(key, String(item));
      }
    } else {
      search.append(key, String(value));
    }
  }
  const query = search.toString();
  return query ? `?${query}` : '';
}

function formatTaskLine(task) {
  const label = STATUS_LABELS[task?.status] ?? task?.status ?? '未知';
  const parts = [`#${task.id} [${label}] ${task.title}`];
  if (task.activeDetail) {
    parts.push(`（${task.activeDetail}）`);
  }
  if (task.startDate) {
    parts.push(`开始 ${task.startDate}`);
  }
  if (task.dueDate) {
    parts.push(`预计截止 ${task.dueDate}`);
  }
  if (task.completedDate) {
    parts.push(`实际完成 ${task.completedDate}`);
  }
  if (task.priority === 'High') {
    parts.push('高优先级');
  }
  return parts.join(' ');
}

function formatDuration(startedAt, endedAt) {
  if (!startedAt || !endedAt) {
    return '';
  }
  const ms = new Date(endedAt).getTime() - new Date(startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) {
    return '';
  }
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function formatRunLine(run) {
  const label = RUN_STATUS_LABELS[run?.status] ?? run?.status ?? '未知';
  const parts = [`- [${label}] 开始 ${run.startedAt ?? '—'}`];
  if (run.endedAt) {
    const duration = formatDuration(run.startedAt, run.endedAt);
    parts.push(`结束 ${run.endedAt}${duration ? `（耗时 ${duration}）` : ''}`);
  }
  if (run.summary) {
    parts.push(`摘要：${run.summary}`);
  }
  if (run.sessionId) {
    parts.push(`会话：${run.sessionId}`);
  }
  return parts.join('，');
}

function textResult(text, isError = false) {
  const result = { content: [{ type: 'text', text: String(text) }] };
  if (isError) {
    result.isError = true;
  }
  return result;
}

function asPositiveInt(value) {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export const TOOLS = [
  {
    name: 'wintask_list_tasks',
    description:
      '列出 WinTask 任务。默认返回未完成任务（待办与进行中），可按状态筛选并限制数量。',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['Todo', 'InProgress', 'Done', 'all'],
          description: '按状态筛选；all 表示不过滤，默认返回 Todo 与 InProgress',
        },
        q: {
          type: 'string',
          maxLength: 100,
          description: '按标题或描述关键词过滤（可选）',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: '最多返回条数，默认 20',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'wintask_create_task',
    description: '在 WinTask 中创建一条新任务（默认状态为待办、优先级中）。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 200, description: '任务标题' },
        description: { type: ['string', 'null'], maxLength: 2000, description: '任务描述（可选）' },
        status: {
          type: 'string',
          enum: ['Todo', 'InProgress', 'Done'],
          description: '初始状态，默认 Todo',
        },
        priority: {
          type: 'string',
          enum: ['Low', 'Medium', 'High'],
          description: '优先级，默认 Medium',
        },
        startDate: {
          type: ['string', 'null'],
          description: '起始日期 YYYY-MM-DD（可选，默认当天）',
        },
        dueDate: {
          type: ['string', 'null'],
          description: '预计截止日期 YYYY-MM-DD（可选）',
        },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'wintask_update_task',
    description:
      '更新 WinTask 任务的标题、描述、状态、优先级、起始日期或预计截止日期（只传需要修改的字段；状态变已完成时后端自动记录实际完成日期）。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'integer', minimum: 1, description: 'WinTask 任务编号' },
        title: { type: 'string', minLength: 1, maxLength: 200, description: '任务标题' },
        description: { type: ['string', 'null'], maxLength: 2000, description: '任务描述' },
        status: {
          type: 'string',
          enum: ['Todo', 'InProgress', 'Done'],
          description: '任务状态',
        },
        priority: { type: 'string', enum: ['Low', 'Medium', 'High'], description: '优先级' },
        startDate: { type: ['string', 'null'], description: '起始日期 YYYY-MM-DD' },
        dueDate: { type: ['string', 'null'], description: '预计截止日期 YYYY-MM-DD' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'wintask_complete_task',
    description: '把 WinTask 任务标记为已完成，并记录一次执行结果。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'integer', minimum: 1, description: 'WinTask 任务编号' },
        summary: { type: 'string', maxLength: 2000, description: '完成说明/执行结果摘要（可选）' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'wintask_get_task_runs',
    description: '查看某个 WinTask 任务的执行记录（状态、开始/结束时间、摘要、会话）。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'integer', minimum: 1, description: 'WinTask 任务编号' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
];

async function callTool(name, rawArgs, context) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const bridgeFile = context.bridgeFile;
  const call = (method, apiPath, body) => callBridge(bridgeFile, method, apiPath, body, context);

  if (name === 'wintask_list_tasks') {
    const status =
      args.status === 'all'
        ? undefined
        : args.status === 'Todo' || args.status === 'InProgress' || args.status === 'Done'
          ? [args.status]
          : ['Todo', 'InProgress'];
    const limit = Number.isInteger(args.limit)
      ? Math.min(Math.max(args.limit, 1), 50)
      : 20;
    const query = buildQuery({
      status,
      q: cleanString(args.q) || undefined,
      limit,
    });
    const result = await call('GET', `/api/bridge/tasks${query}`);
    if (!result.ok) {
      return textResult(`无法读取 WinTask 任务：${result.error}`, true);
    }
    const items = Array.isArray(result.data?.items) ? result.data.items : [];
    if (items.length === 0) {
      return textResult('没有符合条件的 WinTask 任务。');
    }
    return textResult(items.map(formatTaskLine).join('\n'));
  }

  if (name === 'wintask_create_task') {
    const title = cleanString(args.title);
    if (!title) {
      return textResult('创建任务失败：title 不能为空。', true);
    }
    const body = { title };
    if (args.description !== undefined) {
      body.description = args.description === null ? null : cleanString(args.description);
    }
    if (args.status !== undefined) {
      body.status = args.status;
    }
    if (args.priority !== undefined) {
      body.priority = args.priority;
    }
    if (args.startDate !== undefined) {
      body.startDate = args.startDate === null ? null : args.startDate;
    }
    if (args.dueDate !== undefined) {
      body.dueDate = args.dueDate === null ? null : args.dueDate;
    }
    const result = await call('POST', '/api/bridge/tasks', body);
    if (!result.ok) {
      return textResult(`创建任务失败：${result.error}`, true);
    }
    const task = result.data;
    const label = STATUS_LABELS[task?.status] ?? task?.status;
    return textResult(`已创建任务 #${task?.id}：${task?.title}（状态：${label}）`);
  }

  if (name === 'wintask_update_task') {
    const id = asPositiveInt(args.id);
    if (!id) {
      return textResult('更新任务失败：id 必须是正整数。', true);
    }
    const body = {};
    if (args.title !== undefined) {
      body.title = cleanString(args.title);
    }
    if (args.description !== undefined) {
      body.description = args.description === null ? null : cleanString(args.description);
    }
    if (args.status !== undefined) {
      body.status = args.status;
    }
    if (args.priority !== undefined) {
      body.priority = args.priority;
    }
    if (args.startDate !== undefined) {
      body.startDate = args.startDate === null ? null : args.startDate;
    }
    if (args.dueDate !== undefined) {
      body.dueDate = args.dueDate === null ? null : args.dueDate;
    }
    if (Object.keys(body).length === 0) {
      return textResult('更新任务失败：至少需要提供一个要修改的字段。', true);
    }
    const result = await call('PATCH', `/api/bridge/tasks/${id}`, body);
    if (!result.ok) {
      return textResult(`更新任务 #${id} 失败：${result.error}`, true);
    }
    const task = result.data;
    const label = STATUS_LABELS[task?.status] ?? task?.status;
    return textResult(`已更新任务 #${task?.id}：${task?.title}（状态：${label}）`);
  }

  if (name === 'wintask_complete_task') {
    const id = asPositiveInt(args.id);
    if (!id) {
      return textResult('完成任务失败：id 必须是正整数。', true);
    }
    const summary = cleanString(args.summary);
    const body = {};
    if (summary) {
      body.summary = summary;
    }
    if (context.clientName) {
      body.sessionId = `mcp:${String(context.clientName).slice(0, 190)}`;
    }
    body.source = 'mcp';
    const result = await call('POST', `/api/bridge/tasks/${id}/complete`, body);
    if (!result.ok) {
      return textResult(`完成任务 #${id} 失败：${result.error}`, true);
    }
    return textResult(`已完成任务 #${id}：${result.data?.title ?? ''}`);
  }

  if (name === 'wintask_get_task_runs') {
    const id = asPositiveInt(args.id);
    if (!id) {
      return textResult('查询执行记录失败：id 必须是正整数。', true);
    }
    const result = await call('GET', `/api/bridge/tasks/${id}/runs`);
    if (!result.ok) {
      return textResult(`查询任务 #${id} 执行记录失败：${result.error}`, true);
    }
    const items = Array.isArray(result.data?.items) ? result.data.items : [];
    if (items.length === 0) {
      return textResult(`任务 #${id} 暂无执行记录。`);
    }
    return textResult([`任务 #${id} 执行记录：`, ...items.map(formatRunLine)].join('\n'));
  }

  return { protocolError: { code: -32602, message: `未知工具：${String(name)}` } };
}

/**
 * 创建 MCP 消息处理器；返回 async (message) => response | null。
 * 测试可注入 readFile / fetchImpl / env，生产使用默认值。
 */
export function createMcpHandler(options = {}) {
  const env = options.env ?? process.env;
  const bridgeFile = options.bridgeFile ?? resolveBridgeFile(env);
  const state = { clientName: null };
  const context = {
    bridgeFile,
    readFile: options.readFile,
    fetchImpl: options.fetchImpl,
    get clientName() {
      return state.clientName;
    },
  };

  return async function handleMessage(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }
    const isNotification = message.id === undefined || message.id === null;
    const respond = (payload) =>
      isNotification ? null : { jsonrpc: '2.0', id: message.id, ...payload };

    if (typeof message.method !== 'string') {
      // 客户端对服务端请求的响应（当前无服务端发起请求）或非法消息。
      if (isNotification) {
        return null;
      }
      return respond({ error: { code: -32600, message: 'Invalid Request' } });
    }

    const method = message.method;
    const params = message.params && typeof message.params === 'object' ? message.params : {};

    if (method.startsWith('notifications/')) {
      return null;
    }

    if (method === 'initialize') {
      const requested =
        typeof params.protocolVersion === 'string' ? params.protocolVersion : undefined;
      const protocolVersion =
        requested && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : SUPPORTED_PROTOCOL_VERSIONS[0];
      state.clientName =
        params.clientInfo && typeof params.clientInfo.name === 'string'
          ? params.clientInfo.name
          : null;
      return respond({
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          instructions:
            'WinTask 是本地桌面任务清单。可用工具查看、创建、更新、完成任务并查询执行记录；WinTask 未运行时请提示用户先启动。',
        },
      });
    }

    if (method === 'ping') {
      return respond({ result: {} });
    }

    if (method === 'tools/list') {
      return respond({
        result: {
          tools: TOOLS.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema,
          })),
        },
      });
    }

    if (method === 'tools/call') {
      const name = typeof params.name === 'string' ? params.name : '';
      if (!TOOLS.some((tool) => tool.name === name)) {
        return respond({ error: { code: -32602, message: `未知工具：${name}` } });
      }
      try {
        const result = await callTool(name, params.arguments, context);
        if (result && result.protocolError) {
          return respond({ error: result.protocolError });
        }
        return respond({ result });
      } catch (error) {
        const messageText = error instanceof Error ? error.message : String(error);
        return respond({ result: textResult(`工具执行异常：${messageText}`, true) });
      }
    }

    if (isNotification) {
      return null;
    }
    return respond({ error: { code: -32601, message: `Method not found: ${method}` } });
  };
}

/** 把处理器接到 stdio：按行读取 JSON-RPC，按行写回响应；stdout 不输出其他内容。 */
export function createStdioServer(options = {}) {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const handleMessage = createMcpHandler(options);
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  const write = (response) => {
    if (response) {
      output.write(`${JSON.stringify(response)}\n`);
    }
  };

  let chain = Promise.resolve();
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }
    chain = chain.then(async () => {
      let message;
      try {
        message = JSON.parse(trimmed);
      } catch {
        write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      try {
        write(await handleMessage(message));
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        write({
          jsonrpc: '2.0',
          id: message && message.id !== undefined ? message.id : null,
          error: { code: -32603, message: `Internal error: ${text}` },
        });
      }
    });
  });

  return { handleMessage, ready: () => chain };
}
