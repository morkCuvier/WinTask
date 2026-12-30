// 工作内容记录的辅助函数：任务描述摘要与 JSON 字符串数组的编解码。

const DESCRIPTION_MAX_LENGTH = 2000;

/** 将工作内容拼为任务描述（最新工作内容摘要）；how 为空时仅保留“实现”。 */
export function worklogDescription(achieved: string, how?: string | null): string {
  const achievedText = achieved.trim();
  const howText = (how ?? '').trim();
  const text = howText ? `实现：${achievedText}\n方式：${howText}` : `实现：${achievedText}`;
  return text.length > DESCRIPTION_MAX_LENGTH ? text.slice(0, DESCRIPTION_MAX_LENGTH) : text;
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
