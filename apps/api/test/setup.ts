// 测试使用内存 SQLite，不依赖任何外部数据库服务；必须在导入 src/env.ts 之前设置。
process.env.NODE_ENV = 'test';
process.env.DATABASE_FILE = ':memory:';
process.env.BRIDGE_TOKEN = 'test-bridge-token';
