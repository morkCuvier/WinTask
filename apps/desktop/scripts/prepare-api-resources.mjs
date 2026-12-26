// 为 Tauri 发布包准备自包含的 API 运行目录（src-tauri/resources/api）。
// 关键点：
// - 使用 pnpm deploy --prod 生成独立 node_modules（含 @wintask/shared 与全部生产依赖）
// - 明确删除 .env 等本地配置，只保留 api.env.example 模板（真实配置由首次启动复制到 app_config_dir）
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

  cpSync(path.join(apiDir, '.env.example'), path.join(targetApi, 'api.env.example'));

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
    'node_modules',
    'node_modules/@wintask/shared/dist/index.js',
    'node_modules/@wintask/shared/dist/task.js',
    'node_modules/fastify/package.json',
    'api.env.example',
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

  console.log(
    `[prepare-api] 完成：resources/api（迁移 ${drizzleFiles.length} 个，无 .env，模板 api.env.example 已就绪）`,
  );
} catch (error) {
  console.error(`[prepare-api] 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  rmSync(sharedTemp, { recursive: true, force: true });
}
