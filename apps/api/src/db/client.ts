import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { env } from '../env.js';
import * as schema from './schema.js';

const databaseFile = env.DATABASE_FILE;
const isMemory = databaseFile === ':memory:';

if (!isMemory) {
  fs.mkdirSync(path.dirname(path.resolve(databaseFile)), { recursive: true });
}

export const sqlite = new Database(databaseFile);

// WAL 提升并发与崩溃安全性；:memory: 下 journal_mode 会保持 memory，不影响。
if (!isMemory) {
  sqlite.pragma('journal_mode = WAL');
}
sqlite.pragma('foreign_keys = ON');
sqlite.pragma('busy_timeout = 5000');
sqlite.pragma('synchronous = NORMAL');

export const db = drizzle(sqlite, { schema });

export async function closeDb(): Promise<void> {
  if (sqlite.open) {
    sqlite.close();
  }
}
