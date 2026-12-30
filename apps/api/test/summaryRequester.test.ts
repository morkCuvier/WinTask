import { describe, expect, it } from 'vitest';
import {
  buildOpenCodeSummaryArgs,
  openCodeCliCandidates,
  requestOpenCodeSummary,
  type CommandResult,
} from '../src/summaryRequester.js';

describe('opencode summary requester', () => {
  it('builds CLI args with encoded session id and optional taskId command payload', () => {
    expect(buildOpenCodeSummaryArgs('ses_abc123')).toEqual([
      'api',
      'post',
      '/api/session/ses_abc123/command',
      '--data',
      '{"name":"wintask-summary","text":""}',
    ]);
    expect(buildOpenCodeSummaryArgs('ses_abc123', 8)).toEqual([
      'api',
      'post',
      '/api/session/ses_abc123/command',
      '--data',
      '{"name":"wintask-summary","text":"taskId=8"}',
    ]);
    expect(buildOpenCodeSummaryArgs('ses_abc123', 0)).toEqual(buildOpenCodeSummaryArgs('ses_abc123'));
  });

  it('orders CLI candidates from env, npm global exe and PATH fallback', () => {
    const candidates = openCodeCliCandidates(
      { OPENCODE_CLI: 'D:/tools/opencode.exe', APPDATA: 'C:/Roaming', LOCALAPPDATA: 'C:/Local' },
      'win32',
    );
    expect(candidates[0]).toBe('D:/tools/opencode.exe');
    expect(candidates[1]).toBe(
      'C:\\Roaming\\npm\\node_modules\\@opencode\\cli\\bin\\opencode.exe'.replace(/\//g, '\\'),
    );
    expect(candidates).toContain('opencode.exe');
    expect(openCodeCliCandidates({ APPDATA: 'C:/Roaming' }, 'win32')).not.toContain(undefined);
  });

  it('runs the first available CLI candidate and passes summary args', async () => {
    const calls: Array<{ command: string; args: string[] }> = [];
    const runner = async (command: string, args: string[]): Promise<CommandResult> => {
      calls.push({ command, args });
      if (command === 'missing-opencode.exe') {
        return { code: null, notFound: true };
      }
      return { code: 0, stdout: '', stderr: '' };
    };
    const result = await requestOpenCodeSummary('ses_ok', {
      taskId: 12,
      env: { OPENCODE_CLI: 'missing-opencode.exe' },
      runner,
    });
    expect(result).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(calls[1].command).toBe('opencode.exe');
    expect(calls[1].args).toEqual(buildOpenCodeSummaryArgs('ses_ok', 12));
    expect(calls[1].args.join(' ')).toContain('taskId=12');
  });

  it('returns friendly errors for invalid session id, CLI failures and missing CLI', async () => {
    expect(await requestOpenCodeSummary('bad/id')).toEqual({
      ok: false,
      error: 'OpenCode 会话标识不合法',
    });
    expect(await requestOpenCodeSummary('ses_ok', { taskId: 0 })).toEqual({
      ok: false,
      error: 'WinTask 任务编号不合法',
    });

    const failed = await requestOpenCodeSummary('ses_fail', {
      env: { OPENCODE_CLI: 'opencode.exe' },
      runner: async () => ({ code: 1, stderr: 'HTTP 500 Session not found' }),
    });
    expect(failed.ok).toBe(false);
    expect(failed.ok ? '' : failed.error).toContain('调用 OpenCode 失败');
    expect(failed.ok ? '' : failed.error).toContain('Session not found');

    const missing = await requestOpenCodeSummary('ses_missing', {
      env: { OPENCODE_CLI: 'nope.exe' },
      runner: async (command) => ({ code: null, notFound: command !== 'opencode.exe' }),
    });
    expect(missing.ok).toBe(false);
    expect(missing.ok ? '' : missing.error).toContain('调用 OpenCode 失败');

    const none = await requestOpenCodeSummary('ses_none', {
      env: { OPENCODE_CLI: 'nope.exe' },
      runner: async (command) =>
        command === 'opencode.exe' ? { code: null, notFound: true } : { code: null, notFound: true },
    });
    expect(none.ok).toBe(false);
    expect(none.ok ? '' : none.error).toContain('未找到 OpenCode CLI');
  });
});
