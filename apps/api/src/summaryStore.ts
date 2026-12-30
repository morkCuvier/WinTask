// 手动会话总结的存储逻辑：按项目范围查重，重复内容不再添加，不完整的已有任务/记录只补缺失内容。
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import { toLocalDateString } from './date.js';
import { db } from './db/client.js';
import { taskWorklogs, tasks, type TaskRow, type TaskWorklogRow } from './db/schema.js';
import { HttpError } from './errors.js';
import {
  composeTaskTitle,
  isPlaceholderTaskTitle,
  normalizeTitleForMatch,
  stripProjectPrefix,
} from './titles.js';
import {
  encodeStringArray,
  mergeStringArrays,
  parseStringArray,
  refreshTaskDescription,
  worklogDescription,
} from './worklogs.js';

const OPENCODE_SOURCE = 'opencode' as const;
const PLACEHOLDER_SESSION_TITLES = new Set(['', '新会话', 'new session', 'untitled']);

export type SummaryDbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface SummaryItemInput {
  title: string;
  achieved: string;
  how: string;
  files: string[];
  matchTaskId?: number | null;
  matchWorklogId?: number | null;
}

export interface ApplySummaryInput {
  sessionId: string;
  sessionTitle?: string | null;
  project?: string | null;
  taskId?: number;
  items: SummaryItemInput[];
  tools: string[];
}

export type SummaryActionResult = 'created' | 'updated' | 'skipped';

export interface SummaryItemResult {
  taskId: number;
  worklogId: number;
  action: SummaryActionResult;
}

export interface ApplySummaryResult {
  task: TaskRow;
  worklog: TaskWorklogRow;
  tasks: TaskRow[];
  worklogs: TaskWorklogRow[];
  results: SummaryItemResult[];
}

function cleanText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function cleanSessionTitle(value: string | null | undefined): string | null {
  const title = cleanText(value);
  if (!title || PLACEHOLDER_SESSION_TITLES.has(title.toLowerCase())) {
    return null;
  }
  return title.slice(0, 200);
}

/**
 * 应用一次手动会话总结：按工作项查重（模型 matchTaskId/matchWorklogId 优先，
 * 规范化标题与实现内容兜底），新建缺失任务/记录，只补全已有条目的缺失字段。
 */
export function applySessionSummary(
  tx: SummaryDbTx,
  input: ApplySummaryInput,
): ApplySummaryResult {
  const now = new Date();
  const sessionId = input.sessionId;
  const sessionTitle = cleanSessionTitle(input.sessionTitle);
  const sessionTasks = tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.source, OPENCODE_SOURCE), eq(tasks.externalId, sessionId)))
    .orderBy(asc(tasks.id))
    .all();
  const primary = sessionTasks[0];

  let requestedTask: TaskRow | undefined;
  if (input.taskId !== undefined) {
    requestedTask = sessionTasks.find((task) => task.id === input.taskId);
    if (!requestedTask) {
      throw new HttpError(404, '任务不存在');
    }
  }

  const effectiveProject =
    cleanText(input.project) ?? requestedTask?.project ?? primary?.project ?? null;

  // 查重范围：同一项目内的 OpenCode 任务 + 同会话任务（同项目为空时仅同会话）。
  const candidates = effectiveProject
    ? tx
        .select()
        .from(tasks)
        .where(
          and(
            eq(tasks.source, OPENCODE_SOURCE),
            or(eq(tasks.project, effectiveProject), eq(tasks.externalId, sessionId)),
          ),
        )
        .orderBy(asc(tasks.id))
        .all()
    : sessionTasks;

  const taskMap = new Map<number, TaskRow>();
  const worklogsByTask = new Map<number, TaskWorklogRow[]>();
  for (const task of candidates) {
    taskMap.set(task.id, task);
    worklogsByTask.set(task.id, []);
  }
  if (candidates.length > 0) {
    const worklogRows = tx
      .select()
      .from(taskWorklogs)
      .where(
        inArray(
          taskWorklogs.taskId,
          candidates.map((task) => task.id),
        ),
      )
      .orderBy(asc(taskWorklogs.id))
      .all();
    for (const log of worklogRows) {
      worklogsByTask.get(log.taskId)?.push(log);
    }
  }

  const toolsJson = encodeStringArray(input.tools);
  const results: SummaryItemResult[] = [];
  const tasksNeedingDescription = new Set<number>();

  // 规则兜底查重：先比任务标题（去项目前缀），再比已有工作记录标题/实现内容（跨会话同项目也能命中）。
  const findRuleMatchTask = (item: SummaryItemInput): TaskRow | undefined => {
    const normalizedTitle = normalizeTitleForMatch(item.title);
    const normalizedAchieved = normalizeTitleForMatch(item.achieved);
    const sorted = [...taskMap.values()].sort((a, b) => a.id - b.id);
    if (normalizedTitle) {
      const byTaskTitle = sorted.find((task) => {
        const project = task.project ?? effectiveProject;
        return normalizeTitleForMatch(stripProjectPrefix(task.title, project)) === normalizedTitle;
      });
      if (byTaskTitle) {
        return byTaskTitle;
      }
    }
    if (normalizedTitle) {
      const byLogTitle = sorted.find((task) =>
        (worklogsByTask.get(task.id) ?? []).some(
          (log) => normalizeTitleForMatch(log.title) === normalizedTitle,
        ),
      );
      if (byLogTitle) {
        return byLogTitle;
      }
    }
    if (normalizedAchieved) {
      const byLogAchieved = sorted.find((task) =>
        (worklogsByTask.get(task.id) ?? []).some(
          (log) => normalizeTitleForMatch(log.achieved) === normalizedAchieved,
        ),
      );
      if (byLogAchieved) {
        return byLogAchieved;
      }
    }
    return undefined;
  };

  for (let index = 0; index < input.items.length; index += 1) {
    const item = input.items[index];
    const isFirst = index === 0;
    let target: TaskRow | undefined;
    let createdTask = false;

    if (isFirst && requestedTask) {
      target = requestedTask;
    }
    if (!target && item.matchTaskId) {
      const matched = taskMap.get(item.matchTaskId);
      if (matched) {
        target = matched;
      }
    }
    if (!target) {
      target = findRuleMatchTask(item);
    }
    if (!target && isFirst && primary) {
      // 第一项优先写回同会话主任务（兼容旧任务）。
      target = primary;
    }

    if (!target) {
      const coreTitle = isFirst ? (sessionTitle ?? item.title) : item.title;
      const created = tx
        .insert(tasks)
        .values({
          title: composeTaskTitle(effectiveProject, coreTitle),
          description: worklogDescription(item.achieved, item.how),
          status: 'Done',
          previousStatus: null,
          priority: 'Medium',
          startDate: toLocalDateString(now),
          dueDate: null,
          // 新建任务默认已完成：实际完成日期记为当天。
          completedDate: toLocalDateString(now),
          source: OPENCODE_SOURCE,
          externalId: sessionId,
          project: effectiveProject,
          activeDetail: null,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
      if (!created) {
        throw new HttpError(500, '服务器内部错误');
      }
      taskMap.set(created.id, created);
      worklogsByTask.set(created.id, []);
      target = created;
      createdTask = true;
    }

    // 补全已有任务缺失信息：项目、项目标题前缀/占位标题、起始日期。
    let taskUpdated = false;
    if (!createdTask) {
      const projectForTitle = target.project ?? effectiveProject;
      const placeholder = isPlaceholderTaskTitle(target.title, target.project);
      let desiredTitle = target.title;
      if (placeholder) {
        const coreTitle = isFirst ? (sessionTitle ?? item.title) : item.title;
        desiredTitle = composeTaskTitle(projectForTitle, coreTitle);
      } else if (projectForTitle) {
        desiredTitle = composeTaskTitle(projectForTitle, target.title);
      }
      const updates: Partial<typeof tasks.$inferInsert> = {};
      if (desiredTitle && desiredTitle !== target.title) {
        updates.title = desiredTitle;
      }
      if (!target.project && effectiveProject) {
        updates.project = effectiveProject;
      }
      if (!target.startDate) {
        updates.startDate = toLocalDateString(now);
      }
      if (Object.keys(updates).length > 0) {
        updates.updatedAt = now;
        const updated = tx
          .update(tasks)
          .set(updates)
          .where(eq(tasks.id, target.id))
          .returning()
          .get();
        if (!updated) {
          throw new HttpError(500, '服务器内部错误');
        }
        taskMap.set(updated.id, updated);
        target = updated;
        taskUpdated = true;
      }
    }

    const targetLogs = worklogsByTask.get(target.id) ?? [];
    worklogsByTask.set(target.id, targetLogs);

    let matchedLog: TaskWorklogRow | undefined;
    if (item.matchWorklogId) {
      matchedLog = targetLogs.find((log) => log.id === item.matchWorklogId);
    }
    const normalizedItemTitle = normalizeTitleForMatch(item.title);
    if (!matchedLog && normalizedItemTitle) {
      matchedLog = targetLogs.find(
        (log) => normalizeTitleForMatch(log.title) === normalizedItemTitle,
      );
    }
    const normalizedAchieved = normalizeTitleForMatch(item.achieved);
    if (!matchedLog && normalizedAchieved) {
      matchedLog = targetLogs.find(
        (log) => normalizeTitleForMatch(log.achieved) === normalizedAchieved,
      );
    }

    let worklogUpdated = false;
    let resultLog: TaskWorklogRow;
    if (matchedLog) {
      const updates: Partial<typeof taskWorklogs.$inferInsert> = {};
      // 只补缺失字段，不覆盖已有非空内容（保护用户手动编辑）。
      if (!matchedLog.how.trim() && item.how.trim()) {
        updates.how = item.how.trim();
      }
      if (!matchedLog.achieved.trim() && item.achieved.trim()) {
        updates.achieved = item.achieved.trim();
      }
      const existingFiles = parseStringArray(matchedLog.filesJson);
      const mergedFiles = mergeStringArrays(existingFiles, item.files, 30);
      if (mergedFiles.length !== existingFiles.length) {
        updates.filesJson = JSON.stringify(mergedFiles);
      }
      const existingTools = parseStringArray(matchedLog.toolsJson);
      if (existingTools.length === 0 && toolsJson !== '[]') {
        updates.toolsJson = toolsJson;
      }
      if (Object.keys(updates).length > 0) {
        updates.updatedAt = now;
        const updatedLog = tx
          .update(taskWorklogs)
          .set(updates)
          .where(eq(taskWorklogs.id, matchedLog.id))
          .returning()
          .get();
        if (!updatedLog) {
          throw new HttpError(500, '服务器内部错误');
        }
        matchedLog = updatedLog;
        const indexInTarget = targetLogs.findIndex((log) => log.id === updatedLog.id);
        if (indexInTarget >= 0) {
          targetLogs[indexInTarget] = updatedLog;
        }
        worklogUpdated = true;
        tasksNeedingDescription.add(target.id);
      }
      resultLog = matchedLog;
      // 已有记录未变化但任务描述为空时，用已有记录摘要补全任务描述（不完善则完善）。
      const descriptionNeedsFill = !target.description && targetLogs.length > 0;
      if (descriptionNeedsFill) {
        tasksNeedingDescription.add(target.id);
      }
      const action: SummaryActionResult =
        taskUpdated || worklogUpdated || descriptionNeedsFill ? 'updated' : 'skipped';
      results.push({ taskId: target.id, worklogId: resultLog.id, action });
    } else {
      const inserted = tx
        .insert(taskWorklogs)
        .values({
          taskId: target.id,
          title: item.title,
          achieved: item.achieved,
          how: item.how,
          filesJson: encodeStringArray(item.files),
          toolsJson,
          source: 'opencode-summary',
          sessionId,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
      if (!inserted) {
        throw new HttpError(500, '服务器内部错误');
      }
      targetLogs.push(inserted);
      tasksNeedingDescription.add(target.id);
      results.push({ taskId: target.id, worklogId: inserted.id, action: 'created' });
    }
  }

  for (const taskId of tasksNeedingDescription) {
    refreshTaskDescription(tx, taskId, now);
  }

  const first = results[0];
  if (!first) {
    throw new HttpError(500, '服务器内部错误');
  }
  // 完全重复（无新增/完善）时也更新第一项目标任务的 updatedAt，作为 WinTask 按钮轮询的完成信号。
  if (first.action === 'skipped') {
    tx.update(tasks).set({ updatedAt: now }).where(eq(tasks.id, first.taskId)).run();
  }

  const taskIds = [...new Set(results.map((item) => item.taskId))];
  const worklogIds = [...new Set(results.map((item) => item.worklogId))];
  const finalTasks = new Map(
    tx
      .select()
      .from(tasks)
      .where(inArray(tasks.id, taskIds))
      .all()
      .map((task) => [task.id, task]),
  );
  const finalWorklogs = new Map(
    tx
      .select()
      .from(taskWorklogs)
      .where(inArray(taskWorklogs.id, worklogIds))
      .all()
      .map((log) => [log.id, log]),
  );
  const resultTasks = results.map((item) => finalTasks.get(item.taskId));
  const resultWorklogs = results.map((item) => finalWorklogs.get(item.worklogId));
  if (resultTasks.some((task) => !task) || resultWorklogs.some((log) => !log)) {
    throw new HttpError(500, '服务器内部错误');
  }
  return {
    task: resultTasks[0] as TaskRow,
    worklog: resultWorklogs[0] as TaskWorklogRow,
    tasks: resultTasks as TaskRow[],
    worklogs: resultWorklogs as TaskWorklogRow[],
    results,
  };
}
