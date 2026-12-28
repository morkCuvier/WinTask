/**
 * WinTask 的 OpenCode V2 插件（零依赖 ESM）。
 *
 * - 订阅 OpenCode 事件，把会话执行同步为 WinTask 任务（Todo / InProgress / Done）并写入执行记录；
 * - 注册 wintask_* 工具，让模型查看、开始、完成 WinTask 任务；
 * - 通过 WinTask 启动时生成的 bridge.json（端口 + 令牌）访问本机 /api/bridge/*。
 */

import { randomUUID } from 'node:crypto';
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

function normalizeDirectory(value) {
  if (typeof value !== 'string' || !value.trim()) {
    return null;
  }
  const resolved = path.resolve(value.trim());
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * 每个 Location 都会加载一份插件实例，而服务端事件会广播给所有实例；
 * 仅处理 location 与当前插件实例一致的会话事件，避免同一次执行被重复记录。
 * 事件不带 location（如 session.idle）或缺少 ctx.location 时返回 true，由后续状态判断兜底。
 */
export function isOwnLocation(event, ctx) {
  const own = normalizeDirectory(typeof ctx?.location === 'string' ? ctx.location : ctx?.location?.directory);
  const eventDir = normalizeDirectory(event?.location?.directory);
  if (!own || !eventDir) {
    return true;
  }
  return own === eventDir;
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
 * 创建插件实例；deps 仅用于测试注入（fetchImpl / readFile / makeRunId / now）。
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
      const makeRunId = deps.makeRunId ?? (() => randomUUID());
      const now = deps.now ?? (() => Date.now());
      const detailThrottleMs = Number(options.detailThrottleMs ?? 500);

      // sessionID -> { title?, runId?, lastDetailAt? }
      const sessions = new Map();
      const pendingTitles = new Map();

      const call = (method, apiPath, body) =>
        bridgeRequest(bridgeFile, method, apiPath, body, { fetchImpl, readFile });

      function sessionState(sessionId) {
        let state = sessions.get(sessionId);
        if (!state) {
          state = {};
          sessions.set(sessionId, state);
        }
        return state;
      }

      async function updateDetail(sessionId, detail) {
        const state = sessions.get(sessionId);
        if (!state || !state.runId) {
          return;
        }
        const timestamp = now();
        if (state.lastDetailAt && timestamp - state.lastDetailAt < detailThrottleMs) {
          return;
        }
        state.lastDetailAt = timestamp;
        // 同时带上进行中状态与已知标题：插件重载/桥接晚启动导致 runs/start 丢失时，
        // 下一个事件仍能创建出语义正确的进行中任务，而不是只有说明的待办。
        const body = {
          activeDetail: truncateText(detail, 500),
          status: 'InProgress',
        };
        if (state.title) {
          body.title = state.title;
        }
        await call('PUT', `/api/bridge/opencode/sessions/${encodeSession(sessionId)}`, body);
      }

      // 1) 捕获用户提示词，作为尚未生成会话标题时的任务标题来源。
      if (ctx.session && typeof ctx.session.hook === 'function') {
        try {
          await ctx.session.hook('prompt', (event) => {
            const sessionId = event?.sessionID;
            const text = event?.prompt?.text;
            if (!sessionId || typeof text !== 'string') {
              return;
            }
            const title = toTaskTitle(text);
            pendingTitles.set(sessionId, title);
            sessionState(sessionId).title = title;
          });
        } catch (error) {
          console.error('[wintask] 注册 prompt hook 失败', error);
        }
      }

      // 2) 工具执行钩子：若事件带会话信息，则显示具体工具名（不同版本字段不同，全部做守卫）。
      if (ctx.tool && typeof ctx.tool.hook === 'function') {
        try {
          await ctx.tool.hook('execute.before', (event) => {
            const sessionId = event?.sessionID ?? event?.sessionId;
            const tool = event?.tool;
            if (!sessionId || !tool) {
              return;
            }
            void updateDetail(sessionId, `正在执行工具: ${String(tool).slice(0, 80)}`);
          });
        } catch (error) {
          console.error('[wintask] 注册 tool hook 失败', error);
        }
      }

      // 3) 注册 WinTask 任务工具（第二阶段：双向闭环）。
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

      // 4) 事件订阅：把 OpenCode 会话执行同步为 WinTask 任务与执行记录。
      const controller = new AbortController();
      const eventTypes = [
        'session.execution.started',
        'session.execution.succeeded',
        'session.execution.failed',
        'session.execution.interrupted',
        'session.tool.called',
        'session.idle',
        'session.renamed',
        'session.inbox.enqueued',
        'permission.asked',
      ];

      async function endRun(sessionId, state, status, summary) {
        const runId = state.runId ?? makeRunId();
        state.runId = undefined;
        state.lastDetailAt = undefined;
        await call('POST', `/api/bridge/opencode/sessions/${encodeSession(sessionId)}/runs/end`, {
          runId,
          status,
          summary: summary ?? undefined,
        });
      }

      async function handleEvent(event) {
        if (!isOwnLocation(event, ctx)) {
          return;
        }
        const type = event?.type;
        const data = event?.data ?? {};
        const sessionId = data.sessionID;
        if (!sessionId) {
          return;
        }

        if (type === 'session.renamed') {
          const state = sessions.get(sessionId);
          if (!state) {
            return;
          }
          const title = toTaskTitle(data.title, state.title ?? DEFAULT_TITLE);
          state.title = title;
          await call('PUT', `/api/bridge/opencode/sessions/${encodeSession(sessionId)}`, { title });
          return;
        }

        if (type === 'session.inbox.enqueued') {
          const item = data.item;
          const text = item && item.type === 'user' ? item.payload?.text : undefined;
          if (typeof text === 'string') {
            const title = toTaskTitle(text);
            pendingTitles.set(sessionId, title);
            const state = sessionState(sessionId);
            state.title = title;
            // 会话空闲时排队的提示词显示为待办；正在执行时不降级当前任务状态。
            if (!state.runId) {
              await call('PUT', `/api/bridge/opencode/sessions/${encodeSession(sessionId)}`, {
                title,
                status: 'Todo',
                activeDetail: '排队等待执行',
              });
            }
          }
          return;
        }

        if (type === 'session.execution.started') {
          const state = sessionState(sessionId);
          const title = pendingTitles.get(sessionId) ?? state.title;
          pendingTitles.delete(sessionId);
          // 用事件 id 作为执行标识：同一事件广播给多个 location 插件实例时得到相同 runId，
          // 桥接端按 external_run_id 幂等合并，不会重复记录执行。
          const runId =
            typeof event.id === 'string' && event.id.length > 0 ? event.id : makeRunId();
          state.runId = runId;
          state.lastDetailAt = now();
          await call('POST', `/api/bridge/opencode/sessions/${encodeSession(sessionId)}/runs/start`, {
            runId,
            title: title ?? undefined,
            detail: 'OpenCode 执行中',
          });
          return;
        }

        if (type === 'session.execution.succeeded') {
          const state = sessions.get(sessionId);
          if (!state) {
            return;
          }
          await endRun(sessionId, state, 'succeeded', null);
          return;
        }

        if (type === 'session.execution.failed') {
          const state = sessions.get(sessionId);
          if (!state) {
            return;
          }
          const error = data.error ?? {};
          const summary = truncateText(
            typeof error.message === 'string' ? error.message : error.type,
            2000,
          );
          await endRun(sessionId, state, 'failed', summary);
          return;
        }

        if (type === 'session.execution.interrupted') {
          const state = sessions.get(sessionId);
          if (!state) {
            return;
          }
          await endRun(sessionId, state, 'interrupted', truncateText(data.reason, 2000));
          return;
        }

        if (type === 'session.tool.called') {
          await updateDetail(sessionId, '工具执行中');
          return;
        }

        if (type === 'permission.asked') {
          const action = typeof data.action === 'string' ? data.action : '操作';
          await updateDetail(sessionId, `等待确认: ${action}`);
          return;
        }

        if (type === 'session.idle') {
          const state = sessions.get(sessionId);
          if (state?.runId) {
            // 未收到结束事件时兜底收尾，避免任务一直停留在进行中。
            await endRun(sessionId, state, 'interrupted', '会话空闲（未收到结束事件）');
          }
        }
      }

      if (ctx.event && typeof ctx.event.subscribe === 'function') {
        void (async () => {
          try {
            for await (const event of ctx.event.subscribe({
              types: eventTypes,
              signal: controller.signal,
            })) {
              try {
                await handleEvent(event);
              } catch (error) {
                console.error('[wintask] 处理 OpenCode 事件失败', error);
              }
            }
          } catch (error) {
            if (!controller.signal.aborted) {
              console.error('[wintask] OpenCode 事件订阅中断', error);
            }
          }
        })();
      }

      return () => {
        controller.abort();
      };
    },
  };
}

export default createWintaskPlugin();
