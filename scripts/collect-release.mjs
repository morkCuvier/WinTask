// 把 Tauri 打包生成的 NSIS 安装包复制到根目录 release/，方便直接找到最新安装包。
// 只保留当前版本的安装包，避免 release/ 里堆积旧版本。
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tauriConfigPath = path.join(repoRoot, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json');
const tauriConfig = JSON.parse(readFileSync(tauriConfigPath, 'utf8'));
const version = typeof tauriConfig.version === 'string' ? tauriConfig.version : '';

if (!version) {
  console.error(`[release] 无法从 ${tauriConfigPath} 读取版本号`);
  process.exit(1);
}

const fileName = `WinTask_${version}_x64-setup.exe`;
const source = path.join(
  repoRoot,
  'apps',
  'desktop',
  'src-tauri',
  'target',
  'release',
  'bundle',
  'nsis',
  fileName,
);
const releaseDir = path.join(repoRoot, 'release');

if (!existsSync(source)) {
  console.error(`[release] 未找到安装包：${source}`);
  console.error('[release] 请先执行 pnpm --filter @wintask/desktop tauri build');
  process.exit(1);
}

mkdirSync(releaseDir, { recursive: true });
for (const name of readdirSync(releaseDir)) {
  if (/^WinTask_.*_x64-setup\.exe$/.test(name) && name !== fileName) {
    rmSync(path.join(releaseDir, name), { force: true });
  }
}

const destination = path.join(releaseDir, fileName);
copyFileSync(source, destination);
console.log(`[release] 安装包已收集：${destination}`);
