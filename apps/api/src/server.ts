import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { env } from './env.js';
import { HttpError, problemDetailsBody, type FieldErrors } from './errors.js';
import { removeBridgeInfo, writeBridgeInfo } from './bridgeInfo.js';
import { runStartupBackup } from './db/backup.js';
import { closeDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { bridgeRoutes } from './routes/bridge.js';
import { healthRoutes } from './routes/health.js';
import { taskRoutes } from './routes/tasks.js';
import { worklogRoutes } from './routes/worklogs.js';

const CORS_ORIGINS = [
  'http://tauri.localhost',
  'https://tauri.localhost',
  'http://localhost:1420',
  'http://127.0.0.1:1420',
];

function getStatusCode(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'statusCode' in error) {
    const statusCode = (error as { statusCode?: unknown }).statusCode;
    return typeof statusCode === 'number' ? statusCode : undefined;
  }
  return undefined;
}

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: env.NODE_ENV !== 'test' }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cors, {
    origin: CORS_ORIGINS,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  if (env.NODE_ENV !== 'production') {
    await app.register(swagger, {
      openapi: {
        info: { title: 'WinTask API', version: '0.1.0' },
      },
      transform: jsonSchemaTransform,
    });
    await app.register(swaggerUi, { routePrefix: '/docs' });
  }

  // Fastify 在注册路由时绑定当前错误处理器：必须先设置，再注册路由。
  app.setErrorHandler((error, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      const errors: FieldErrors = {};
      for (const validationError of error.validation) {
        const key = validationError.instancePath.split('/').filter(Boolean)[0] ?? '_root';
        const list = (errors[key] ??= []);
        list.push(validationError.message ?? '参数不合法');
      }
      reply
        .code(400)
        .type('application/problem+json')
        .send(problemDetailsBody(400, '请求参数校验失败', errors));
      return;
    }

    if (error instanceof HttpError) {
      reply
        .code(error.statusCode)
        .type('application/problem+json')
        .send(problemDetailsBody(error.statusCode, error.title, error.errors));
      return;
    }

    // Fastify/JSON 解析等框架层错误（如非法 JSON body）没有 zod validation 结构，统一映射为 400。
    if (getStatusCode(error) === 400) {
      reply
        .code(400)
        .type('application/problem+json')
        .send(problemDetailsBody(400, '请求参数校验失败'));
      return;
    }

    request.log.error(error);
    reply
      .code(500)
      .type('application/problem+json')
      .send(problemDetailsBody(500, '服务器内部错误'));
  });

  app.setNotFoundHandler((_request, reply) => {
    reply
      .code(404)
      .type('application/problem+json')
      .send(problemDetailsBody(404, '接口不存在'));
  });

  await app.register(healthRoutes, { prefix: '/api' });
  await app.register(taskRoutes, { prefix: '/api' });
  await app.register(worklogRoutes, { prefix: '/api' });
  await app.register(bridgeRoutes, { prefix: '/api/bridge' });

  return app;
}

async function start() {
  let app: FastifyInstance | undefined;
  try {
    app = await buildApp();
    // 迁移前先备份已有数据库，备份失败不阻塞启动。
    await runStartupBackup(app.log);
    await runMigrations();
    app.log.info('数据库迁移完成');
    await app.listen({ host: env.HOST, port: env.PORT });
    const address = app.server.address();
    const port = typeof address === 'object' && address ? address.port : env.PORT;
    writeBridgeInfo(port);
    app.log.info(`本地桥接信息已写入（port=${port}）`);
    process.once('exit', removeBridgeInfo);
  } catch (err) {
    if (app) {
      app.log.error(err, 'WinTask API 启动失败');
    } else {
      console.error('WinTask API 启动失败', err);
    }
    await closeDb().catch(() => undefined);
    process.exit(1);
  }
}

const entry = process.argv[1];
const isMain = entry !== undefined && import.meta.url === pathToFileURL(path.resolve(entry)).href;

if (isMain) {
  void start();
}
