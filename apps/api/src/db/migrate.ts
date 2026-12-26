import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { db } from './client.js';

// 默认读取 apps/api/drizzle（源码 src/db 与构建产物 dist/db 均位于 apps/api 下两层）；
// 安装版由启动器通过 MIGRATIONS_DIR 指向资源目录中的 api/drizzle。
const defaultMigrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

export async function runMigrations(): Promise<void> {
  const migrationsFolder = process.env.MIGRATIONS_DIR
    ? path.resolve(process.env.MIGRATIONS_DIR)
    : defaultMigrationsFolder;
  await migrate(db, { migrationsFolder });
}
