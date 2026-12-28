// 把 WinTask 的 OpenCode 插件复制到 OpenCode 全局插件目录（~/.config/opencode/plugins/wintask-bridge）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configDir = process.env.OPENCODE_CONFIG_DIR
  ? path.resolve(process.env.OPENCODE_CONFIG_DIR)
  : path.join(os.homedir(), '.config', 'opencode');
const targetDir = path.join(configDir, 'plugins', 'wintask-bridge');

fs.rmSync(targetDir, { recursive: true, force: true });
fs.mkdirSync(targetDir, { recursive: true });
for (const file of ['index.js', 'package.json']) {
  fs.copyFileSync(path.join(packageDir, file), path.join(targetDir, file));
}

console.log(`[wintask] OpenCode 插件已安装到 ${targetDir}`);
