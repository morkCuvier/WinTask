#!/usr/bin/env node
// WinTask MCP 服务（stdio）：供 OpenCode、Claude Code、Codex、WorkBuddy 等支持 MCP 的客户端接入。
// 仅通过 stdout 输出 JSON-RPC 协议消息，日志与错误一律写入 stderr。
import path from 'node:path';
import { createStdioServer } from './server.js';

const args = process.argv.slice(2);
let bridgeFile;
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === '--bridge-file' && args[index + 1]) {
    bridgeFile = path.resolve(args[index + 1]);
    index += 1;
  }
}

const server = createStdioServer({ bridgeFile });

process.on('uncaughtException', (error) => {
  process.stderr.write(`[wintask-mcp] 未捕获异常: ${error?.stack ?? error}\n`);
});
process.on('unhandledRejection', (error) => {
  process.stderr.write(`[wintask-mcp] 未处理的 Promise 拒绝: ${error?.stack ?? error}\n`);
});

void server;
