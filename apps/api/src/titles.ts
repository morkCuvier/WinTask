// 任务标题组合与查重辅助：OpenCode 任务标题统一带项目名前缀，便于第一眼识别与区分项目。

export const PROJECT_TITLE_SEPARATOR = ' · ';
const TASK_TITLE_MAX_LENGTH = 200;
const PLACEHOLDER_OPENCODE_TITLES = [
  'OpenCode 任务',
  'OpenCode 执行中',
  'OpenCode 排队中',
  'OpenCode 会话',
  'OpenCode 任务（失败）',
  'OpenCode 任务（中断）',
];

/** 给标题拼上项目前缀；已有相同前缀时不重复拼接，并按 200 字上限截断。 */
export function composeTaskTitle(project: string | null | undefined, title: string): string {
  const trimmedTitle = title.trim();
  const cleanProject = (project ?? '').trim();
  if (!cleanProject) {
    return trimmedTitle.slice(0, TASK_TITLE_MAX_LENGTH);
  }
  const prefix = `${cleanProject}${PROJECT_TITLE_SEPARATOR}`;
  const full = trimmedTitle.startsWith(prefix) ? trimmedTitle : `${prefix}${trimmedTitle}`;
  return full.slice(0, TASK_TITLE_MAX_LENGTH);
}

/** 去掉标题开头的项目前缀（若存在）。 */
export function stripProjectPrefix(
  title: string,
  project: string | null | undefined,
): string {
  const trimmed = title.trim();
  const cleanProject = (project ?? '').trim();
  if (!cleanProject) {
    return trimmed;
  }
  const prefix = `${cleanProject}${PROJECT_TITLE_SEPARATOR}`;
  return trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed;
}

/** 规范化标题用于查重：忽略大小写、空白与标点符号。 */
export function normalizeTitleForMatch(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

/** 判断任务标题是否为自动占位（旧版中性标题/项目占位），便于用总结内容完善。 */
export function isPlaceholderTaskTitle(
  title: string,
  project: string | null | undefined,
): boolean {
  const trimmed = title.trim();
  if (!trimmed) {
    return true;
  }
  const core = stripProjectPrefix(trimmed, project);
  if (PLACEHOLDER_OPENCODE_TITLES.includes(core)) {
    return true;
  }
  // 兼容旧版 `OpenCode 执行中 · 项目名` 等格式。
  return PLACEHOLDER_OPENCODE_TITLES.some((placeholder) => trimmed.startsWith(`${placeholder} · `));
}
