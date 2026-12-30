// 从 WinTask 侧请求 OpenCode 对指定会话执行 /wintask-summary：
// 通过本机 OpenCode CLI 调用本地服务的命令接口，避免硬编码端口与鉴权细节。
import { execFile } from 'node:child_process';
import path from 'node:path';

export const OPENCODE_SUMMARY_COMMAND = 'wintask-summary';

export interface CommandResult {
  code: number | null;
  stdout?: string;
  stderr?: string;
  notFound?: boolean;
}

export type CommandRunner = (command: string, args: string[]) => Promise<CommandResult>;

export type RequestSummaryResult = { ok: true } | { ok: false; error: string };

/** OpenCode 会话 ID 仅允许字母、数字、下划线与连字符，避免参数注入。 */
export function isValidSessionId(sessionId: string): boolean {
  return /^[A-Za-z0-9_-]{1,200}$/.test(sessionId);
}

/** 构造 OpenCode CLI 参数；taskId 通过命令 text（即命令参数）传给插件，用于把总结写回当前任务。 */
export function buildOpenCodeSummaryArgs(sessionId: string, taskId?: number): string[] {
  const text = Number.isInteger(taskId) && (taskId as number) > 0 ? `taskId=${taskId}` : '';
  return [
    'api',
    'post',
    `/api/session/${encodeURIComponent(sessionId)}/command`,
    '--data',
    JSON.stringify({ name: OPENCODE_SUMMARY_COMMAND, text }),
  ];
}

/** 依次尝试的 OpenCode CLI 候选：环境变量 → npm 全局安装的 exe → PATH 中的 opencode.exe。 */
export function openCodeCliCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const candidates: string[] = [];
  const add = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) {
      candidates.push(trimmed);
    }
  };

  add(env.OPENCODE_CLI);
  if (platform === 'win32') {
    if (env.APPDATA) {
      add(path.join(env.APPDATA, 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'));
    }
    if (env.LOCALAPPDATA) {
      add(path.join(env.LOCALAPPDATA, 'Programs', 'opencode', 'opencode.exe'));
    }
    add('opencode.exe');
  } else {
    add('opencode');
  }
  return candidates;
}

function defaultRunner(command: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { timeout: 30_000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        const out = typeof stdout === 'string' ? stdout : String(stdout ?? '');
        const errText = typeof stderr === 'string' ? stderr : String(stderr ?? '');
        if (!error) {
          resolve({ code: 0, stdout: out, stderr: errText });
          return;
        }
        const codeValue = (error as NodeJS.ErrnoException & { code?: string | number }).code;
        if (codeValue === 'ENOENT') {
          resolve({ code: null, stdout: out, stderr: errText, notFound: true });
          return;
        }
        resolve({
          code: typeof codeValue === 'number' ? codeValue : 1,
          stdout: out,
          stderr: errText || error.message,
        });
      },
    );
  });
}

/** 请求 OpenCode 对指定会话执行整会话总结命令；只触发，不等待模型生成完成。 */
export async function requestOpenCodeSummary(
  sessionId: string,
  options: { taskId?: number; env?: NodeJS.ProcessEnv; runner?: CommandRunner } = {},
): Promise<RequestSummaryResult> {
  if (!isValidSessionId(sessionId)) {
    return { ok: false, error: 'OpenCode 会话标识不合法' };
  }
  if (
    options.taskId !== undefined &&
    (!Number.isInteger(options.taskId) || options.taskId < 1)
  ) {
    return { ok: false, error: 'WinTask 任务编号不合法' };
  }
  const env = options.env ?? process.env;
  const runner = options.runner ?? defaultRunner;
  const args = buildOpenCodeSummaryArgs(sessionId, options.taskId);
  let lastError = '';

  for (const candidate of openCodeCliCandidates(env)) {
    let result: CommandResult;
    try {
      result = await runner(candidate, args);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      lastError = message;
      continue;
    }
    if (result.notFound) {
      lastError = 'not found';
      continue;
    }
    if (result.code === 0) {
      return { ok: true };
    }
    const detail = (result.stderr || result.stdout || '').trim().slice(0, 200);
    return { ok: false, error: `调用 OpenCode 失败${detail ? `：${detail}` : ''}` };
  }

  return {
    ok: false,
    error: `未找到 OpenCode CLI，请确认已安装并运行 OpenCode 或设置 OPENCODE_CLI 环境变量${
      lastError && lastError !== 'not found' ? `（${lastError}）` : ''
    }`,
  };
}
