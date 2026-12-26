import { sql } from 'drizzle-orm';
import { bigint, check, date, index, pgTable, timestamp, varchar } from 'drizzle-orm/pg-core';

export const tasks = pgTable(
  'tasks',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedByDefaultAsIdentity(),
    title: varchar('title', { length: 200 }).notNull(),
    description: varchar('description', { length: 2000 }),
    status: varchar('status', { length: 20 }).notNull().default('Todo'),
    previousStatus: varchar('previous_status', { length: 20 }),
    priority: varchar('priority', { length: 20 }).notNull().default('Medium'),
    dueDate: date('due_date', { mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('ix_tasks_status').on(t.status),
    index('ix_tasks_due_date').on(t.dueDate),
    check('ck_tasks_title_not_blank', sql`btrim(${t.title}) <> ''`),
    check('ck_tasks_status', sql`${t.status} in ('Todo','InProgress','Done')`),
    check('ck_tasks_previous_status', sql`${t.previousStatus} in ('Todo','InProgress')`),
    check('ck_tasks_previous_status_only_done', sql`${t.status} = 'Done' or ${t.previousStatus} is null`),
    check('ck_tasks_priority', sql`${t.priority} in ('Low','Medium','High')`),
  ],
);

export type TaskRow = typeof tasks.$inferSelect;
