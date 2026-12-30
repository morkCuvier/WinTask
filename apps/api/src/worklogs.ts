// 工作内容记录的辅助函数：任务描述摘要、JSON 字符串数组编解码与描述同步。
import { desc, eq } from 'drizzle-orm';
import { db } from './db/client.js';
import { taskWorklogs, tasks } from './db/schema.js';

const DESCRIPTION_MAX_LENGTH = 2000;

export type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** 将工作内容拼为任务描述（最新工作内容摘要）；how 为空时仅保留“实现”。 */
export function worklogDescription(achieved: string, how?: string | null): string {
  const achievedText = achieved.trim();
  const howText = (how ?? '').trim();
  const text = howText ? `实现：${achievedText}\n方式：${howText}` : `实现：${achievedText}`;
  return text.length > DESCRIPTION_MAX_LENGTH ? text.slice(0, DESCRIPTION_MAX_LENGTH) : text;
}

/** 任务描述始终等于最新一条工作内容记录摘要；无记录时清空。 */
export function refreshTaskDescription(tx: DbTx, taskId: number, now: Date): void {
  const latest = tx
    .select()
    .from(taskWorklogs)
    .where(eq(taskWorklogs.taskId, taskId))
    .orderBy(desc(taskWorklogs.createdAt), desc(taskWorklogs.id))
    .limit(1)
    .get();
  tx.update(tasks)
    .set({
      description: latest ? worklogDescription(latest.achieved, latest.how) : null,
      updatedAt: now,
    })
    .where(eq(tasks.id, taskId))
    .run();
}

/** 解析数据库中的 JSON 字符串数组；损坏时回落为空数组。 */
export function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) {
    return [];
  }
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value)) {
      return [];
    }
    return value.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

/** 规范化并序列化字符串数组（去空、去首尾空白、截断长度）。 */
export function encodeStringArray(values: readonly string[] | undefined, maxItems = 30): string {
  if (!Array.isArray(values)) {
    return '[]';
  }
  const normalized = values
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .slice(0, maxItems);
  return JSON.stringify(normalized);
}

/** 合并并去重字符串数组（保留已有顺序，最多 maxItems 个）。 */
export function mergeStringArrays(
  existing: readonly string[] | undefined,
  incoming: readonly string[] | undefined,
  maxItems = 30,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of [...(existing ?? []), ...(incoming ?? [])]) {
    if (typeof value !== 'string') {
      continue;
    }
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= maxItems) {
      break;
    }
  }
  return result;
}
