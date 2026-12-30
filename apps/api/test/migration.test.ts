import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

const migrationsDir = fileURLToPath(new URL('../drizzle', import.meta.url));

function migrationStatements(fileName: string): string[] {
  return fs
    .readFileSync(path.join(migrationsDir, fileName), 'utf8')
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

describe('sqlite migrations', () => {
  it('upgrades a 0000 database with existing tasks through 0004 (start date, multi-task sessions and project backfill)', () => {
    const db = new Database(':memory:');
    const files = [
      '0000_flimsy_moon_knight.sql',
      '0001_reflective_talkback.sql',
      '0002_reflective_firedrake.sql',
      '0003_serious_mongu.sql',
      '0004_empty_ben_urich.sql',
      '0005_parallel_exodus.sql',
    ];
    for (const statement of migrationStatements(files[0])) {
      db.exec(statement);
    }
    // 用本地中午避免 UTC 偏移跨日，验证回填按本地日期计算。
    const createdAt = new Date(2026, 2, 15, 12, 0, 0).getTime();
    db.prepare('INSERT INTO tasks (title, status, created_at) VALUES (?, ?, ?)').run(
      '旧任务',
      'Todo',
      createdAt,
    );
    for (const statement of migrationStatements(files[1])) {
      db.exec(statement);
    }
    db.prepare(
      "INSERT INTO tasks (title, status, source, external_id) VALUES ('OpenCode 执行中 · WinTask', 'Todo', 'opencode', 'ses_a')",
    ).run();
    db.prepare(
      "INSERT INTO tasks (title, status, source, external_id) VALUES ('OpenCode 任务 · TrainPGSQLTanant', 'Todo', 'opencode', 'ses_b')",
    ).run();
    db.prepare(
      "INSERT INTO tasks (title, status, source, external_id) VALUES ('OpenCode 任务', 'Todo', 'opencode', 'ses_c')",
    ).run();
    db.prepare(
      "INSERT INTO tasks (title, status, source, external_id) VALUES ('WinTask · 新格式会话标题', 'Todo', 'opencode', 'ses_d')",
    ).run();

    for (const file of files.slice(2)) {
      for (const statement of migrationStatements(file)) {
        db.exec(statement);
      }
    }

    const rows = db
      .prepare(
        'SELECT id, title, source, external_id, active_detail, start_date, project, completed_date FROM tasks ORDER BY id',
      )
      .all() as Array<Record<string, unknown>>;
    expect(rows[0]).toEqual({
      id: 1,
      title: '旧任务',
      source: 'manual',
      external_id: null,
      active_detail: null,
      start_date: '2026-03-15',
      project: null,
      completed_date: null,
    });
    expect(rows[1].project).toBe('WinTask');
    expect(rows[2].project).toBe('TrainPGSQLTanant');
    expect(rows[3].project).toBeNull();
    // 新格式标题（项目名在前）不应被当成旧的“状态 · 项目名”提取。
    expect(rows[4].project).toBeNull();
    expect(String(rows[1].start_date)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // 历史任务不回填实际完成日期（新列全部为 NULL）。
    for (const row of rows) {
      expect(row.completed_date).toBeNull();
    }

    for (const table of ['task_runs', 'task_worklogs']) {
      const found = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(table);
      expect(found).toBeTruthy();
    }
    // 唯一索引已移除：同一 OpenCode 会话可以关联多条任务；project 索引已建立。
    const oldIndex = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'ux_tasks_source_external_id'",
      )
      .get();
    expect(oldIndex).toBeUndefined();
    const projectIndex = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'ix_tasks_project'",
      )
      .get();
    expect(projectIndex).toBeTruthy();
    db.prepare(
      "INSERT INTO tasks (title, source, external_id, project) VALUES ('工作项 A', 'opencode', 'ses_same', 'WinTask')",
    ).run();
    db.prepare(
      "INSERT INTO tasks (title, source, external_id, project) VALUES ('工作项 B', 'opencode', 'ses_same', 'WinTask')",
    ).run();
    const count = db
      .prepare("SELECT count(*) AS total FROM tasks WHERE external_id = 'ses_same'")
      .get() as { total: number };
    expect(count.total).toBe(2);
    // 项目名长度约束生效；表重建后外键检查无异常。
    expect(() =>
      db
        .prepare(
          "INSERT INTO tasks (title, source, external_id, project) VALUES ('超长项目', 'opencode', 'ses_long', ?)",
        )
        .run('a'.repeat(101)),
    ).toThrow();
    const foreignKeyErrors = db.prepare('PRAGMA foreign_key_check').all();
    expect(foreignKeyErrors).toEqual([]);
    db.close();
  });
});
