import fs from 'node:fs';
import path from 'node:path';
import { env } from './env.js';

/** 桥接发现文件路径：优先 BRIDGE_FILE；内存测试库返回 null；默认与数据库文件同目录。 */
export function bridgeFilePath(): string | null {
  if (process.env.BRIDGE_FILE) {
    return path.resolve(process.env.BRIDGE_FILE);
  }
  if (env.DATABASE_FILE === ':memory:') {
    return null;
  }
  return path.join(path.dirname(path.resolve(env.DATABASE_FILE)), 'bridge.json');
}

/** 写入桥接发现信息（端口、令牌、进程号），供 OpenCode 插件连接本机 API。 */
export function writeBridgeInfo(port: number): string | null {
  const file = bridgeFilePath();
  if (!file) {
    return null;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const info = {
    version: 1,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    token: env.BRIDGE_TOKEN,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  };
  fs.writeFileSync(file, `${JSON.stringify(info, null, 2)}\n`);
  return file;
}

export function removeBridgeInfo(): void {
  const file = bridgeFilePath();
  if (file) {
    fs.rmSync(file, { force: true });
  }
}
