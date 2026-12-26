import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { healthResponseSchema } from '@wintask/shared';

export async function healthRoutes(app: FastifyInstance) {
  const server = app.withTypeProvider<ZodTypeProvider>();
  server.get(
    '/health',
    { schema: { response: { 200: healthResponseSchema } } },
    async () => ({ service: 'wintask-api' as const, status: 'ok' as const }),
  );
}
