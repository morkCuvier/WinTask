import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BACKUP_KEEP,
  backupDatabase,
  backupDirFor,
  formatBackupTimestamp,
  hasTasksSchema,
  pruneBackups,
  runStartupBackup,
} from '../src/db/backup.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wintask-backup-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('startup backup', () => {
  it('skips backup in test environment or :memory: database', async () => {
    const logs: string[] = [];
    const result = await runStartupBackup({
      info: (msg) => logs.push(msg),
      warn: (msg) => logs.push(msg),
    });
    expect(result).toBeNull();
    expect(logs).toEqual([]);
  });

  it('only treats databases with the tasks table as initialized', () => {
    const dir = makeTempDir();
    const db = new Database(path.join(dir, 'wintask.db'));
    expect(hasTasksSchema(db)).toBe(false);
    db.exec('CREATE TABLE tasks (id integer primary key)');
    expect(hasTasksSchema(db)).toBe(true);
    db.close();
  });

  it('creates a consistent backup file containing existing rows', async () => {
    const dir = makeTempDir();
    const dbFile = path.join(dir, 'wintask.db');
    const backupDir = path.join(dir, 'backups');
    const source = new Database(dbFile);
    source.exec('CREATE TABLE tasks (id integer primary key, title text)');
    source.prepare('INSERT INTO tasks (title) VALUES (?)').run('保留的数据');

    const destination = await backupDatabase(source, backupDir, new Date(2026, 11, 28, 9, 8, 7, 6));
    source.close();

    expect(path.basename(destination)).toBe('wintask-20261228-090807-006.db');
    const backup = new Database(destination, { readonly: true });
    const row = backup.prepare('SELECT title FROM tasks').get() as { title: string };
    backup.close();
    expect(row.title).toBe('保留的数据');
  });

  it('keeps only the newest 5 backups and ignores unrelated files', () => {
    const dir = makeTempDir();
    for (let index = 0; index < 7; index += 1) {
      const date = new Date(2026, 11, 28, 10, 0, index, 0);
      fs.writeFileSync(path.join(dir, `wintask-${formatBackupTimestamp(date)}.db`), 'x');
    }
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'keep me');
    fs.writeFileSync(path.join(dir, 'other.db'), 'keep me too');

    const removed = pruneBackups(dir);

    expect(removed).toHaveLength(2);
    const left = fs.readdirSync(dir).sort();
    expect(left).toContain('notes.txt');
    expect(left).toContain('other.db');
    expect(left.filter((name) => name.startsWith('wintask-'))).toEqual([
      'wintask-20261228-100002-000.db',
      'wintask-20261228-100003-000.db',
      'wintask-20261228-100004-000.db',
      'wintask-20261228-100005-000.db',
      'wintask-20261228-100006-000.db',
    ]);
    expect(BACKUP_KEEP).toBe(5);
  });

  it('derives backup directory from database file or BACKUP_DIR', () => {
    const previous = process.env.BACKUP_DIR;
    delete process.env.BACKUP_DIR;
    try {
      expect(backupDirFor('C:\\data\\wintask.db')).toBe(
        path.join(path.dirname(path.resolve('C:\\data\\wintask.db')), 'backups'),
      );
      process.env.BACKUP_DIR = path.join(os.tmpdir(), 'custom-backup');
      expect(backupDirFor('C:\\data\\wintask.db')).toBe(path.resolve(os.tmpdir(), 'custom-backup'));
    } finally {
      if (previous === undefined) {
        delete process.env.BACKUP_DIR;
      } else {
        process.env.BACKUP_DIR = previous;
      }
    }
  });
});
