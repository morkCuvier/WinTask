/**
 * WinTask 的 OpenCode V2 插件（零依赖 ESM）。
 *
 * - 不订阅 OpenCode 事件、不实时修改 WinTask；只在手动执行 /wintask-summary 时总结会话并查重写入；
 * - 注册 wintask_* 工具，让模型查看、开始、完成 WinTask 任务；
 * - 通过 WinTask 启动时生成的 bridge.json（端口 + 令牌）访问本机 /api/bridge/*。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PLUGIN_ID = 'wintask';
export const DEFAULT_TITLE = 'OpenCode 会话';
const REQUEST_TIMEOUT_MS = 2500;

const STATUS_LABELS = {
  Todo: '待办',
  InProgress: '进行中',
  Done: '已完成',
};

/** 默认桥接发现文件：%APPDATA%\com.wintask.app\bridge.json。 */
export function defaultBridgeFile(env = process.env) {
  if (env.APPDATA) {
    return path.join(env.APPDATA, 'com.wintask.app', 'bridge.json');
  }
  return path.join(os.homedir(), '.config', 'com.wintask.app', 'bridge.json');
}

export function resolveBridgeFile(options = {}, env = process.env) {
  if (options && typeof options.bridgeFile === 'string' && options.bridgeFile.trim()) {
    return path.resolve(options.bridgeFile.trim());
  }
  if (env.WINTASK_BRIDGE_FILE) {
    return path.resolve(env.WINTASK_BRIDGE_FILE);
  }
  return defaultBridgeFile(env);
}

/** 从用户提示词提取任务标题：取第一个非空行、去掉常见 Markdown 前缀并截断到 200 字。 */
export function toTaskTitle(text, fallback = DEFAULT_TITLE) {
  if (typeof text !== 'string') {
    return fallback;
  }
  const line = text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => item.length > 0);
  if (!line) {
    return fallback;
  }
  const cleaned = line
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^>\s*/, '')
    .replace(/^`+|`+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) {
    return fallback;
  }
  return cleaned.length > 200 ? cleaned.slice(0, 200) : cleaned;
}

export function truncateText(text, maxLength) {
  if (typeof text !== 'string') {
    return null;
  }
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

/** 取事件/插件所在目录的项目名，用于区分不同项目的 OpenCode 任务（不包含任何提示词内容）。 */
export function projectNameFrom(event, ctx) {
  const directory =
    event?.location?.directory ??
    (typeof ctx?.location === 'string' ? ctx.location : ctx?.location?.directory);
  if (typeof directory !== 'string' || !directory.trim()) {
    return '';
  }
  return path.basename(directory.trim()).slice(0, 40);
}

const PLACEHOLDER_SESSION_TITLES = new Set(['新会话', 'new session', 'untitled']);

/** 过滤 OpenCode 未命名时的占位标题，避免把无意义标题写进任务。 */
export function isUsableSessionTitle(title) {
  if (typeof title !== 'string' || !title.trim()) {
    return false;
  }
  return !PLACEHOLDER_SESSION_TITLES.has(title.trim().toLowerCase());
}

/** 从 ctx.session.generate 的返回值中提取文本（不同版本可能返回字符串或带 text/content 的对象）。 */
export function extractGeneratedText(result) {
  if (typeof result === 'string') {
    return result;
  }
  if (result && typeof result === 'object') {
    if (typeof result.text === 'string') {
      return result.text;
    }
    if (Array.isArray(result.content)) {
      return result.content
        .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join('\n');
    }
  }
  return '';
}

/** 规范化单个工作项（标题/实现/方式/涉及文件/模型匹配编号）；标题与实现至少有一个。 */
function normalizeSummaryItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const title = truncateText(raw.title, 200);
  const achieved = truncateText(raw.achieved, 800);
  const how = truncateText(raw.how, 800);
  if (!title && !achieved) {
    return null;
  }
  const files = Array.isArray(raw.files)
    ? raw.files
        .filter((file) => typeof file === 'string' && file.trim())
        .map((file) => file.trim().slice(0, 300))
        .slice(0, 30)
    : [];
  const matchTaskId =
    Number.isInteger(raw.matchTaskId) && raw.matchTaskId > 0 ? raw.matchTaskId : null;
  const matchWorklogId =
    Number.isInteger(raw.matchWorklogId) && raw.matchWorklogId > 0 ? raw.matchWorklogId : null;
  return { title, achieved, how, files, matchTaskId, matchWorklogId };
}

/**
 * 解析模型返回的总结 JSON：支持 items 多工作项格式，也兼容旧的单对象格式；
 * 允许 Markdown 代码块包裹，没有有效工作项时返回 null 交给兜底。
 */
export function parseSummaryJson(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return null;
  }
  let candidate = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(candidate);
  if (fenced) {
    candidate = fenced[1].trim();
  }
  let parsed = null;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(candidate.slice(start, end + 1));
      } catch {
        parsed = null;
      }
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const rawItems = Array.isArray(parsed.items) ? parsed.items : [parsed];
  const items = rawItems.map(normalizeSummaryItem).filter(Boolean).slice(0, 20);
  if (items.length === 0) {
    return null;
  }
  return { items };
}

/** 解析 /wintask-summary 命令参数中的 taskId（支持 "taskId=12"、纯数字 12；无参数返回 undefined）。 */
export function parseSummaryTaskId(input) {
  const raw =
    typeof input === 'string'
      ? input
      : input && typeof input === 'object'
        ? [input.prompt?.text, input.arguments, input.text]
            .filter((value) => typeof value === 'string')
            .join(' ')
        : '';
  if (typeof raw !== 'string' || !raw.trim()) {
    return undefined;
  }
  const trimmed = raw.trim();
  const matched = /(?:^|\s)taskId\s*=\s*(\d{1,10})(?:\s|$)/i.exec(trimmed);
  const digits = matched ? matched[1] : /^(\d{1,10})$/.exec(trimmed)?.[1];
  if (!digits) {
    return undefined;
  }
  const value = Number(digits);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

const SESSION_TEXT_LIMIT = 4000;
const SEGMENT_LIMIT = 600;

/**
 * 从整个会话上下文中提取总结素材：
 * 所有 assistant 回复文本（按时间顺序、逐条截断并限制总量）、全会话改动文件并集、工具调用总次数。
 * 不保留用户提示词原文，只用于向模型生成总结。
 */
export function collectSessionMaterial(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const assistants = list.filter((message) => message?.type === 'assistant');
  const segments = [];
  const files = new Set();
  const toolCounts = new Map();

  for (const message of assistants) {
    const content = Array.isArray(message.content) ? message.content : [];
    const text = content
      .filter((part) => part?.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text.trim())
      .filter(Boolean)
      .join('\n')
      .trim();
    if (text) {
      segments.push(truncateText(text, SEGMENT_LIMIT) ?? '');
    }
    if (Array.isArray(message.snapshot?.files)) {
      for (const file of message.snapshot.files) {
        if (typeof file === 'string' && file.trim()) {
          files.add(file.trim());
        }
      }
    }
    if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part?.type === 'tool' && typeof part.name === 'string' && part.name.trim()) {
          toolCounts.set(part.name.trim(), (toolCounts.get(part.name.trim()) ?? 0) + 1);
        }
      }
    }
  }

  const lastText = segments.length > 0 ? segments[segments.length - 1] : '';
  let finalText = segments.join('\n---\n');
  if (finalText.length > SESSION_TEXT_LIMIT && segments.length > 1) {
    const first = segments[0];
    const tail = [];
    let used = first.length;
    for (let index = segments.length - 1; index >= 1; index -= 1) {
      const segment = segments[index];
      if (used + segment.length + 10 > SESSION_TEXT_LIMIT) {
        break;
      }
      tail.unshift(segment);
      used += segment.length + 10;
    }
    const omitted = segments.length - 1 - tail.length;
    finalText = [first, omitted > 0 ? `（省略中间 ${omitted} 条回复）` : '', ...tail]
      .filter(Boolean)
      .join('\n---\n');
  }
  if (finalText.length > SESSION_TEXT_LIMIT) {
    finalText = finalText.slice(0, SESSION_TEXT_LIMIT);
  }

  return {
    finalText,
    lastText,
    messageCount: assistants.length,
    files: [...files].slice(0, 30),
    tools: [...toolCounts.entries()].map(([name, count]) => ({ name, count })),
  };
}

/** 把同项目已有任务与工作记录整理成供模型查重匹配的简要清单（控制长度上限）。 */
function formatExistingTasksForPrompt(existingTasks) {
  const list = Array.isArray(existingTasks) ? existingTasks : [];
  const blocks = [];
  let totalLength = 0;
  for (const task of list) {
    if (!task || typeof task !== 'object') {
      continue;
    }
    const lines = [`任务 #${task.id}：${task.title ?? ''}`];
    const description = truncateText(task.description ?? '', 160);
    if (description) {
      lines.push(`  描述：${description.replace(/\r?\n/g, ' ')}`);
    }
    for (const log of Array.isArray(task.worklogs) ? task.worklogs : []) {
      const achieved = truncateText(log.achieved ?? '', 120) ?? '';
      lines.push(
        `  记录 #${log.id}：${log.title ?? ''}｜实现：${achieved.replace(/\r?\n/g, ' ')}`,
      );
    }
    const block = lines.join('\n');
    if (totalLength + block.length > 3500) {
      break;
    }
    blocks.push(block);
    totalLength += block.length + 2;
  }
  return blocks.join('\n');
}

/** 构建让模型输出严格 JSON 的整会话总结指令（仅在手动执行 /wintask-summary 或点击按钮时调用）。 */
export function buildSummaryPrompt({
  sessionTitle,
  finalText,
  files = [],
  tools = [],
  messageCount,
  existingTasks = [],
}) {
  const fileText = files.length > 0 ? files.join('、') : '（无记录）';
  const toolText =
    tools.length > 0 ? tools.map((item) => `${item.name}×${item.count}`).join('、') : '（无记录）';
  const existingText = formatExistingTasksForPrompt(existingTasks);
  return [
    '请作为任务总结助手，根据下面 OpenCode 整个会话的执行信息，总结整个会话的成果（不要只看最后一轮）。',
    '如果同一会话完成了多个不同任务/工作项，请按工作项拆分为 items 多项；同一任务的多轮修改合并为一项；只有一个工作项时 items 只放一个元素。',
    '如果某个工作项与下方“已有任务与工作记录”中的任务相同或相近，请填写 matchTaskId（已有任务编号）；若该任务下已有对应的内容记录，可填写 matchWorklogId（已有记录编号）。已有记录缺少实现方式、涉及文件、描述等内容时，请在对应字段给出补全后的完整内容；不要编造不存在的编号，没有匹配就不填这两个字段。',
    '只输出一个 JSON 对象，不要 Markdown 代码块或额外说明，字段如下：',
    '{"items":[{"title":"不超过40字的成果标题，说明实现了什么","achieved":"1-3句话说明实现了什么","how":"1-3句话说明如何实现（关键步骤、修改文件、工具）","files":["相关文件路径"],"matchTaskId":12,"matchWorklogId":34}]}',
    sessionTitle ? `会话标题：${sessionTitle}` : '',
    existingText ? `已有任务与工作记录（用于查重匹配，编号可填入 matchTaskId/matchWorklogId）：\n${existingText}` : '',
    `会话回复摘要（按时间顺序${messageCount ? `，共 ${messageCount} 条` : ''}）：\n${finalText || '（无文本回复）'}`,
    `改动文件：${fileText}`,
    `使用工具：${toolText}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** 模型总结不可用时的确定性兜底：从整会话摘录与文件/工具信息拼出简洁总结。 */
export function buildFallbackSummary(material, sessionTitle, defaultTitle = DEFAULT_TITLE) {
  const titleSource = material.lastText || material.finalText || '';
  const firstLine =
    titleSource
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? '';
  const cleanedTitle = firstLine
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^>\s*/, '')
    .replace(/^`+|`+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const title =
    truncateText(cleanedTitle, 60) ??
    truncateText(sessionTitle, 60) ??
    truncateText(defaultTitle, 60) ??
    DEFAULT_TITLE;
  const achieved = truncateText(material.finalText, 600) ?? '完成了一次 OpenCode 会话执行';
  const howParts = [];
  if (material.files.length > 0) {
    const shown = material.files.slice(0, 5).join('、');
    howParts.push(
      `修改文件：${shown}${material.files.length > 5 ? ` 等 ${material.files.length} 个` : ''}`,
    );
  }
  if (material.tools.length > 0) {
    howParts.push(
      `使用工具：${material.tools
        .slice(0, 6)
        .map((item) => `${item.name}×${item.count}`)
        .join('、')}`,
    );
  }
  return {
    items: [
      {
        title,
        achieved,
        how: howParts.join('；') || '未记录实现细节',
        files: material.files ?? [],
      },
    ],
  };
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
    const raw = readFile(file, 'utf8');
    return parseBridgeInfo(raw);
  } catch {
    return null;
  }
}

/** 调用 WinTask 桥接接口；任何失败都返回 { ok: false }，不向 OpenCode 抛异常。 */
export async function bridgeRequest(file, method, apiPath, body, deps = {}) {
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
      return { ok: false, status: response.status, error: title };
    }
    return { ok: true, data };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message || '请求 WinTask 失败' };
  } finally {
    clearTimeout(timer);
  }
}

function encodeSession(sessionId) {
  return encodeURIComponent(String(sessionId));
}

function formatTaskLine(task) {
  const label = STATUS_LABELS[task?.status] ?? task?.status ?? '未知';
  const parts = [`#${task.id} [${label}] ${task.title}`];
  if (task.activeDetail) {
    parts.push(`（${task.activeDetail}）`);
  }
  if (task.dueDate) {
    parts.push(`截止 ${task.dueDate}`);
  }
  if (task.priority === 'High') {
    parts.push('高优先级');
  }
  return parts.join(' ');
}

function toolText(text) {
  return { content: String(text) };
}

function buildQuery(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) {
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

/**
 * 创建插件实例；deps 仅用于测试注入（fetchImpl / readFile）。
 * 插件不订阅 OpenCode 事件、不实时写入 WinTask，只在手动执行 /wintask-summary 时总结并写入。
 */
export function createWintaskPlugin(deps = {}) {
  return {
    id: PLUGIN_ID,
    async setup(ctx) {
      const options = ctx && typeof ctx.options === 'object' && ctx.options ? ctx.options : {};
      if (options.enabled === false) {
        return undefined;
      }

      const bridgeFile = resolveBridgeFile(options);
      const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
      const readFile = deps.readFile ?? fs.readFileSync;

      const call = (method, apiPath, body) =>
        bridgeRequest(bridgeFile, method, apiPath, body, { fetchImpl, readFile });

      // 1) 注册 WinTask 任务工具（模型主动操作任务，独立于自动同步）。
      if (ctx.tool && typeof ctx.tool.transform === 'function') {
        try {
          await ctx.tool.transform((editor) => {
            if (typeof editor.namespace === 'function') {
              editor.namespace({
                name: 'wintask',
                description: 'WinTask 桌面任务清单（待办 / 进行中 / 已完成）',
              });
            }
            editor.add({
              name: 'list_tasks',
              description:
                '列出 WinTask 任务。默认返回未完成任务（待办与进行中），可按状态筛选。',
              input: {
                type: 'object',
                properties: {
                  status: {
                    type: 'string',
                    enum: ['Todo', 'InProgress', 'Done', 'all'],
                    description: '按状态筛选；all 表示不过滤，默认返回 Todo 与 InProgress',
                  },
                  limit: { type: 'integer', minimum: 1, maximum: 50 },
                },
                additionalProperties: false,
              },
              options: { namespace: 'wintask', codemode: true },
              execute: async (input) => {
                const args = input && typeof input === 'object' ? input : {};
                const limit = Number.isInteger(args.limit)
                  ? Math.min(Math.max(args.limit, 1), 50)
                  : 20;
                const query = buildQuery({
                  status:
                    args.status === 'all'
                      ? undefined
                      : args.status === 'Todo' ||
                          args.status === 'InProgress' ||
                          args.status === 'Done'
                        ? [args.status]
                        : ['Todo', 'InProgress'],
                  limit,
                });
                const result = await call('GET', `/api/bridge/tasks${query}`);
                if (!result.ok) {
                  return toolText(`无法读取 WinTask 任务：${result.error}`);
                }
                const items = Array.isArray(result.data?.items) ? result.data.items : [];
                if (items.length === 0) {
                  return toolText('没有符合条件的 WinTask 任务。');
                }
                return toolText(items.map(formatTaskLine).join('\n'));
              },
            });
            editor.add({
              name: 'start_task',
              description: '把 WinTask 任务标记为进行中（开始处理）。',
              input: {
                type: 'object',
                properties: {
                  id: { type: 'integer', minimum: 1, description: 'WinTask 任务编号' },
                },
                required: ['id'],
                additionalProperties: false,
              },
              options: { namespace: 'wintask', codemode: true },
              execute: async (input) => {
                const id = input && typeof input === 'object' ? Number(input.id) : NaN;
                if (!Number.isInteger(id) || id < 1) {
                  return toolText('任务编号不合法。');
                }
                const result = await call('POST', `/api/bridge/tasks/${id}/start`, {
                  detail: 'OpenCode 处理中',
                });
                if (!result.ok) {
                  return toolText(`开始任务 #${id} 失败：${result.error}`);
                }
                return toolText(`已开始任务 #${id}：${result.data?.title ?? ''}（状态：进行中）`);
              },
            });
            editor.add({
              name: 'complete_task',
              description: '把 WinTask 任务标记为已完成，并记录一次执行结果。',
              input: {
                type: 'object',
                properties: {
                  id: { type: 'integer', minimum: 1, description: 'WinTask 任务编号' },
                  summary: { type: 'string', description: '完成说明/执行结果摘要（可选）' },
                },
                required: ['id'],
                additionalProperties: false,
              },
              options: { namespace: 'wintask', codemode: true },
              execute: async (input, context) => {
                const id = input && typeof input === 'object' ? Number(input.id) : NaN;
                if (!Number.isInteger(id) || id < 1) {
                  return toolText('任务编号不合法。');
                }
                const summary =
                  input && typeof input === 'object' ? truncateText(input.summary, 2000) : null;
                const sessionId =
                  context && typeof context.sessionID === 'string' ? context.sessionID : undefined;
                const result = await call('POST', `/api/bridge/tasks/${id}/complete`, {
                  summary: summary ?? undefined,
                  sessionId,
                  source: 'opencode-tool',
                });
                if (!result.ok) {
                  return toolText(`完成任务 #${id} 失败：${result.error}`);
                }
                return toolText(`已完成任务 #${id}：${result.data?.title ?? ''}`);
              },
            });
          });
        } catch (error) {
          console.error('[wintask] 注册任务工具失败', error);
        }
      }

      // 2) 手动触发的模型总结命令（只有用户执行 /wintask-summary 或点击 WinTask 按钮才会调用模型，不自动执行）。
      async function summarizeSession(sessionId, taskId) {
        let messages = [];
        if (ctx.session && typeof ctx.session.context === 'function') {
          try {
            const context = await ctx.session.context({ sessionID: sessionId });
            messages = Array.isArray(context?.data)
              ? context.data
              : Array.isArray(context?.messages)
                ? context.messages
                : Array.isArray(context)
                  ? context
                  : [];
          } catch (error) {
            console.error('[wintask] 读取会话上下文失败', error);
          }
        }

        // 会话标题与项目（location.directory 的项目目录名）；读取不到会话信息时用当前插件目录兜底项目。
        let sessionTitle = undefined;
        let sessionProject = undefined;
        if (ctx.session && typeof ctx.session.get === 'function') {
          try {
            const detail = await ctx.session.get({ sessionID: sessionId });
            const info = detail && typeof detail === 'object' && detail.data ? detail.data : detail;
            if (info && typeof info.title === 'string') {
              const title = truncateText(info.title, 200);
              if (title && isUsableSessionTitle(title)) {
                sessionTitle = title;
              }
            }
            const directory =
              info?.location?.directory ??
              (typeof info?.location === 'string' ? info.location : null);
            if (typeof directory === 'string' && directory.trim()) {
              sessionProject = path.basename(directory.trim()).slice(0, 100);
            }
          } catch {
            // 读取不到会话信息不影响总结，继续使用回复内容与插件目录。
          }
        }
        const project = sessionProject || projectNameFrom({}, ctx) || undefined;

        // 拉取同项目已有任务/工作记录摘要，供模型查重匹配；失败时不阻塞总结（API 端仍会规则兜底）。
        let existingTasks = [];
        const contextPath = `/api/bridge/opencode/sessions/${encodeSession(sessionId)}/summary-context${
          project ? `?project=${encodeURIComponent(project)}` : ''
        }`;
        const contextResult = await call('GET', contextPath);
        if (contextResult.ok && Array.isArray(contextResult.data?.items)) {
          existingTasks = contextResult.data.items;
        }

        const material = collectSessionMaterial(messages);
        let summary = null;
        if (ctx.session && typeof ctx.session.generate === 'function') {
          try {
            const generated = await ctx.session.generate({
              sessionID: sessionId,
              prompt: buildSummaryPrompt({ sessionTitle, ...material, existingTasks }),
            });
            summary = parseSummaryJson(extractGeneratedText(generated));
          } catch (error) {
            console.error('[wintask] 模型生成会话总结失败，使用摘录兜底', error);
          }
        }
        const fallback = buildFallbackSummary(material, sessionTitle, DEFAULT_TITLE);
        if (!summary) {
          summary = fallback;
        }

        const rawItems =
          Array.isArray(summary?.items) && summary.items.length > 0
            ? summary.items
            : fallback.items;
        const items = rawItems.slice(0, 20).map((item, index) => {
          const fallbackTitle =
            index === 0
              ? (truncateText(sessionTitle, 60) ?? DEFAULT_TITLE)
              : toTaskTitle(item.achieved ?? '', `工作项 ${index + 1}`).slice(0, 60);
          const title = truncateText(item.title, 60) ?? fallbackTitle;
          const achieved =
            truncateText(item.achieved, 800) ?? truncateText(material.finalText, 300) ?? '已完成';
          const how = truncateText(item.how, 800) ?? '未记录实现细节';
          const files =
            Array.isArray(item.files) && item.files.length > 0
              ? item.files
              : rawItems.length === 1
                ? material.files
                : [];
          const matchTaskId =
            Number.isInteger(item.matchTaskId) && item.matchTaskId > 0 ? item.matchTaskId : null;
          const matchWorklogId =
            Number.isInteger(item.matchWorklogId) && item.matchWorklogId > 0
              ? item.matchWorklogId
              : null;
          return {
            title: title.slice(0, 200),
            achieved: achieved.slice(0, 2000),
            how: how.slice(0, 2000),
            files: files.slice(0, 30),
            ...(matchTaskId ? { matchTaskId } : {}),
            ...(matchWorklogId ? { matchWorklogId } : {}),
          };
        });
        if (items.length === 0) {
          return;
        }

        // 只在手动总结时写入（API 按项目范围查重：重复内容跳过、不完整内容补全）。
        const result = await call(
          'POST',
          `/api/bridge/opencode/sessions/${encodeSession(sessionId)}/summary`,
          {
            ...(taskId ? { taskId } : {}),
            ...(project ? { project } : {}),
            ...(sessionTitle ? { sessionTitle } : {}),
            items,
            tools: material.tools.map((item) => `${item.name}×${item.count}`),
          },
        );
        if (!result.ok) {
          throw new Error(`写入 WinTask 总结失败：${result.error}`);
        }
        return result.data;
      }

      if (ctx.command && typeof ctx.command.transform === 'function') {
        try {
          await ctx.command.transform((editor) => {
            editor.add({
              name: 'wintask-summary',
              description:
                '用模型总结当前 OpenCode 会话的成果并写回 WinTask 任务（仅手动执行时调用模型，重复内容不重复添加）',
              execute: async (input) => {
                const sessionID = input && typeof input === 'object' ? input.sessionID : undefined;
                if (!sessionID) {
                  return;
                }
                await summarizeSession(sessionID, parseSummaryTaskId(input));
              },
            });
          });
        } catch (error) {
          console.error('[wintask] 注册总结命令失败', error);
        }
      }

      return undefined;
    },
  };
}

export default createWintaskPlugin();