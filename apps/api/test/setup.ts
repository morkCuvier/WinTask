import dotenv from 'dotenv';

dotenv.config({ path: process.env.ENV_FILE ?? '.env', quiet: true });

if (!process.env.TEST_DATABASE_URL) {
  throw new Error('缺少 TEST_DATABASE_URL，请在 apps/api/.env 中配置测试库连接串');
}

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.NODE_ENV = 'test';
