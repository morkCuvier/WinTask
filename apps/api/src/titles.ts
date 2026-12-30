// 任务标题组合辅助：OpenCode 任务标题统一带项目名前缀，便于第一眼识别与区分项目。

export const PROJECT_TITLE_SEPARATOR = ' · ';
const TASK_TITLE_MAX_LENGTH = 200;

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
