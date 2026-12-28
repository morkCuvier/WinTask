// 为 Tauri 发布包准备自包含的 API 运行目录（src-tauri/resources/api）。
// 关键点：
// - 使用 pnpm deploy --prod 生成独立 node_modules（含 @wintask/shared 与全部生产依赖）
// - 复制构建机 node.exe 作为内置运行时，目标机无需安装 Node.js
// - 明确删除 .env 等本地配置；SQLite 数据库与备份在运行时写入用户数据目录，不再需要 api.env 模板
// - 将 @wintask/shared 编译为 JS：Node 不支持对 node_modules 下的 TypeScript 源码做类型剥离

import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, '..');
const rootDir = path.resolve(desktopDir, '../..');
const apiDir = path.join(rootDir, 'apps', 'api');
const resourcesDir = path.join(desktopDir, 'src-tauri', 'resources');
const targetApi = path.join(resourcesDir, 'api');
const sharedTemp = mkdtempSync(path.join(os.tmpdir(), 'wintask-shared-'));

function quoteArg(arg) {
  return /[\s"]/u.test(arg) ? `"${arg.replaceAll('"', '\\"')}"` : arg;
}

function run(command, args) {
  // Windows 下需通过 shell 执行 pnpm.cmd；传完整命令字符串可避免 Node 的 DEP0190 警告。
  const result =
    process.platform === 'win32'
      ? spawnSync([command, ...args].map(quoteArg).join(' '), {
          cwd: rootDir,
          stdio: 'inherit',
          shell: true,
        })
      : spawnSync(command, args, { cwd: rootDir, stdio: 'inherit' });
  if (result.status !== 0) {
    rmSync(sharedTemp, { recursive: true, force: true });
    console.error(`[prepare-api] 命令失败 (${result.status}): ${command} ${args.join(' ')}`);
    process.exit(result.status ?? 1);
  }
}

try {
  if (!existsSync(path.join(apiDir, 'dist', 'server.js'))) {
    console.error('[prepare-api] 缺少 apps/api/dist/server.js，请先执行 pnpm build');
    process.exit(1);
  }

  rmSync(resourcesDir, { recursive: true, force: true });
  mkdirSync(resourcesDir, { recursive: true });

  // 必须使用 hoisted 布局：Tauri 资源打包不会跟随 pnpm 默认的 Junction/Symlink 目录，
  // 使用默认虚拟存储会导致安装包内缺少 fastify 等依赖。
  console.log(
    '[prepare-api] pnpm deploy --prod --offline --config.node-linker=hoisted -> src-tauri/resources/api',
  );
  run('pnpm', [
    '--filter',
    '@wintask/api',
    'deploy',
    '--prod',
    '--offline',
    '--config.node-linker=hoisted',
    targetApi,
  ]);

  for (const name of [
    'src',
    'test',
    '.env',
    '.env.example',
    'drizzle.config.ts',
    'tsconfig.json',
    'tsconfig.build.json',
    'vitest.config.ts',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
  ]) {
    rmSync(path.join(targetApi, name), { recursive: true, force: true });
  }

  if (existsSync(path.join(targetApi, '.env'))) {
    console.error('[prepare-api] 检测到 resources/api/.env，已中止打包（禁止携带真实配置）');
    process.exit(1);
  }

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  if (!Number.isInteger(nodeMajor) || nodeMajor < 22) {
    console.error(`[prepare-api] 构建所需 Node.js 必须 ≥ 22，当前为 ${process.versions.node}`);
    process.exit(1);
  }
  const bundledNode = path.join(targetApi, 'node.exe');
  console.log(`[prepare-api] 复制内置 node.exe（${process.version}）`);
  cpSync(process.execPath, bundledNode);

  console.log('[prepare-api] 编译 @wintask/shared 为 JS');
  run('pnpm', [
    '--filter',
    '@wintask/api',
    'exec',
    'tsc',
    '--outDir',
    sharedTemp,
    '--module',
    'NodeNext',
    '--moduleResolution',
    'NodeNext',
    '--target',
    'ES2023',
    '--skipLibCheck',
    '--rewriteRelativeImportExtensions',
    '--declaration',
    'false',
    path.join(rootDir, 'packages', 'shared', 'src', 'index.ts'),
    path.join(rootDir, 'packages', 'shared', 'src', 'task.ts'),
  ]);

  const sharedDest = path.join(targetApi, 'node_modules', '@wintask', 'shared');
  rmSync(sharedDest, { recursive: true, force: true });
  mkdirSync(path.join(sharedDest, 'dist'), { recursive: true });
  cpSync(sharedTemp, path.join(sharedDest, 'dist'), { recursive: true });
  writeFileSync(
    path.join(sharedDest, 'package.json'),
    `${JSON.stringify(
      {
        name: '@wintask/shared',
        version: '0.1.0',
        private: true,
        type: 'module',
        exports: { '.': './dist/index.js' },
      },
      null,
      2,
    )}\n`,
  );

  const required = [
    'dist/server.js',
    'drizzle',
    'node.exe',
    'node_modules',
    'node_modules/@wintask/shared/dist/index.js',
    'node_modules/@wintask/shared/dist/task.js',
    'node_modules/fastify/package.json',
    'node_modules/better-sqlite3/package.json',
  ];
  for (const rel of required) {
    if (!existsSync(path.join(targetApi, rel))) {
      throw new Error(`缺少必要的运行时资源: ${rel}`);
    }
  }
  if (existsSync(path.join(targetApi, '.env'))) {
    throw new Error('resources/api/.env 不应存在');
  }
  const nodeModulesEntries = readdirSync(path.join(targetApi, 'node_modules'), {
    withFileTypes: true,
  });
  const linkedEntries = nodeModulesEntries.filter((entry) => entry.isSymbolicLink());
  if (linkedEntries.length > 0) {
    throw new Error(
      `resources/api/node_modules 仍包含符号链接/Junction：${linkedEntries
        .map((entry) => entry.name)
        .join(', ')}（Tauri 打包不会跟随它们）`,
    );
  }
  const drizzleFiles = readdirSync(path.join(targetApi, 'drizzle')).filter((name) =>
    name.endsWith('.sql'),
  );
  if (drizzleFiles.length === 0) {
    throw new Error('resources/api/drizzle 中没有迁移 SQL');
  }

  // 用随包内置的 node.exe 实际加载 better-sqlite3，确认原生二进制与运行时匹配。
  console.log('[prepare-api] 用内置 node.exe 冒烟校验 better-sqlite3');
  const smoke = spawnSync(
    bundledNode,
    [
      '-e',
      "const Database = require('better-sqlite3'); const db = new Database(':memory:'); db.prepare('select 1').get(); db.close();",
    ],
    { cwd: targetApi, encoding: 'utf8' },
  );
  if (smoke.status !== 0) {
    throw new Error(
      `内置 node.exe 无法加载 better-sqlite3：${smoke.stderr || smoke.stdout || '未知错误'}`,
    );
  }

  console.log(
    `[prepare-api] 完成：resources/api（迁移 ${drizzleFiles.length} 个，无 .env，内置 node.exe 与 better-sqlite3 冒烟通过）`,
  );
} catch (error) {
  console.error(`[prepare-api] 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  rmSync(sharedTemp, { recursive: true, force: true });
}
