CREATE TABLE `tasks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`status` text DEFAULT 'Todo' NOT NULL,
	`previous_status` text,
	`priority` text DEFAULT 'Medium' NOT NULL,
	`due_date` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "ck_tasks_title_not_blank" CHECK(trim("tasks"."title") <> ''),
	CONSTRAINT "ck_tasks_title_length" CHECK(length("tasks"."title") <= 200),
	CONSTRAINT "ck_tasks_description_length" CHECK("tasks"."description" is null or length("tasks"."description") <= 2000),
	CONSTRAINT "ck_tasks_status" CHECK("tasks"."status" in ('Todo','InProgress','Done')),
	CONSTRAINT "ck_tasks_previous_status" CHECK("tasks"."previous_status" in ('Todo','InProgress')),
	CONSTRAINT "ck_tasks_previous_status_only_done" CHECK("tasks"."status" = 'Done' or "tasks"."previous_status" is null),
	CONSTRAINT "ck_tasks_priority" CHECK("tasks"."priority" in ('Low','Medium','High'))
);
--> statement-breakpoint
CREATE INDEX `ix_tasks_status` ON `tasks` (`status`);--> statement-breakpoint
CREATE INDEX `ix_tasks_due_date` ON `tasks` (`due_date`);