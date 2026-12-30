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
  it('upgrades a 0000 database with existing tasks through 0003 (start date backfill and multi-task sessions)', () => {
    const db = new Database(':memory:');
    const files = [
      '0000_flimsy_moon_knight.sql',
      '0001_reflective_talkback.sql',
      '0002_reflective_firedrake.sql',
      '0003_serious_mongu.sql',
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

    for (const file of files.slice(1)) {
      for (const statement of migrationStatements(file)) {
        db.exec(statement);
      }
    }

    const row = db
      .prepare('SELECT title, source, external_id, active_detail, start_date FROM tasks')
      .get() as Record<string, unknown>;
    expect(row).toEqual({
      title: '旧任务',
      source: 'manual',
      external_id: null,
      active_detail: null,
      start_date: '2026-03-15',
    });
    for (const table of ['task_runs', 'task_worklogs']) {
      const found = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(table);
      expect(found).toBeTruthy();
    }
    // 唯一索引已移除：同一 OpenCode 会话可以关联多条任务。
    const oldIndex = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'ux_tasks_source_external_id'",
      )
      .get();
    expect(oldIndex).toBeUndefined();
    db.prepare(
      "INSERT INTO tasks (title, source, external_id) VALUES ('工作项 A', 'opencode', 'ses_same')",
    ).run();
    db.prepare(
      "INSERT INTO tasks (title, source, external_id) VALUES ('工作项 B', 'opencode', 'ses_same')",
    ).run();
    const count = db
      .prepare("SELECT count(*) AS total FROM tasks WHERE external_id = 'ses_same'")
      .get() as { total: number };
    expect(count.total).toBe(2);
    db.close();
  });
});
