import { randomBytes } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ path: process.env.ENV_FILE ?? '.env', quiet: true });

const envSchema = z.object({
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5080),
  // SQLite 单文件路径；测试用 `:memory:`，开发默认存到 apps/api/data（已被 .gitignore 忽略）。
  DATABASE_FILE: z.string().min(1).default(path.resolve('data', 'wintask.db')),
  // 桥接令牌：OpenCode 插件通过 bridge.json 读取，Bearer 令牌校验 /api/bridge/*；未配置时每次启动随机生成。
  BRIDGE_TOKEN: z.string().min(8).default(() => randomBytes(24).toString('hex')),
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default(process.env.VITEST ? 'test' : 'development'),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('环境变量校验失败：');
  for (const issue of parsed.error.issues) {
    console.error(`- ${issue.path.join('.')}: ${issue.message}`);
  }
  process.exit(1);
}

export const env = parsed.data;
