import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { env } from '../env.js';
import { sqlite } from './client.js';

export const BACKUP_KEEP = 5;

const BACKUP_FILE_PATTERN = /^wintask-\d{8}-\d{6}-\d{3}\.db$/;

export interface BackupLogger {
  info(message: string): void;
  warn(message: string): void;
}

/** 备份目录：优先 BACKUP_DIR，缺省为数据库文件同级的 backups/。 */
export function backupDirFor(databaseFile: string): string {
  if (process.env.BACKUP_DIR) {
    return path.resolve(process.env.BACKUP_DIR);
  }
  return path.join(path.dirname(path.resolve(databaseFile)), 'backups');
}

/** 本地时间戳，文件名可按字典序排序：YYYYMMDD-HHmmss-SSS。 */
export function formatBackupTimestamp(date: Date): string {
  const pad = (value: number, length: number) => String(value).padStart(length, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1, 2)}${pad(date.getDate(), 2)}` +
    `-${pad(date.getHours(), 2)}${pad(date.getMinutes(), 2)}${pad(date.getSeconds(), 2)}` +
    `-${pad(date.getMilliseconds(), 3)}`
  );
}

/** 只保留目录中最新 keep 份 wintask-*.db 备份，其余删除。 */
export function pruneBackups(backupDir: string, keep = BACKUP_KEEP): string[] {
  const files = fs
    .readdirSync(backupDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && BACKUP_FILE_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse();
  const removed: string[] = [];
  for (const name of files.slice(keep)) {
    fs.rmSync(path.join(backupDir, name), { force: true });
    removed.push(name);
  }
  return removed;
}

/** 用 better-sqlite3 的在线备份 API 备份当前连接，WAL 模式下安全；返回备份文件路径。 */
export async function backupDatabase(
  database: Database.Database,
  backupDir: string,
  date = new Date(),
): Promise<string> {
  fs.mkdirSync(backupDir, { recursive: true });
  const destination = path.join(backupDir, `wintask-${formatBackupTimestamp(date)}.db`);
  await database.backup(destination);
  return destination;
}

/** 数据库是否已包含 tasks 表；首次启动时连接刚创建的空库没有该表，不应备份。 */
export function hasTasksSchema(database: Database.Database): boolean {
  const row = database
    .prepare("select count(*) as count from sqlite_master where type = 'table' and name = 'tasks'")
    .get() as { count: number };
  return row.count > 0;
}

/**
 * API 启动时调用：数据库文件已存在、已包含 tasks 表且非测试/内存库时备份一份并清理旧备份。
 * 失败只记日志，不阻塞启动；返回备份路径，跳过或失败返回 null。
 */
export async function runStartupBackup(logger: BackupLogger): Promise<string | null> {
  if (env.NODE_ENV === 'test' || env.DATABASE_FILE === ':memory:') {
    return null;
  }
  const databaseFile = path.resolve(env.DATABASE_FILE);
  if (!fs.existsSync(databaseFile) || !hasTasksSchema(sqlite)) {
    return null;
  }

  try {
    const backupDir = backupDirFor(databaseFile);
    const destination = await backupDatabase(sqlite, backupDir);
    const removed = pruneBackups(backupDir);
    logger.info(
      `数据库已备份到 ${destination}${removed.length > 0 ? `（清理旧备份 ${removed.length} 份）` : ''}`,
    );
    return destination;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`数据库备份失败（不影响启动）: ${message}`);
    return null;
  }
}
