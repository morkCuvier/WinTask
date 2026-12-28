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
  it('upgrades a 0000 database with existing tasks to the OpenCode bridge schema', () => {
    const db = new Database(':memory:');
    for (const statement of migrationStatements('0000_flimsy_moon_knight.sql')) {
      db.exec(statement);
    }
    db.prepare("INSERT INTO tasks (title, status) VALUES ('旧任务', 'Todo')").run();

    for (const statement of migrationStatements('0001_reflective_talkback.sql')) {
      db.exec(statement);
    }

    const row = db
      .prepare('SELECT title, source, external_id, active_detail FROM tasks')
      .get() as Record<string, unknown>;
    expect(row).toEqual({
      title: '旧任务',
      source: 'manual',
      external_id: null,
      active_detail: null,
    });
    const runsTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'task_runs'")
      .get();
    expect(runsTable).toBeTruthy();
    db.close();
  });
});
