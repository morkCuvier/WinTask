CREATE TABLE `task_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`status` text NOT NULL,
	`session_id` text,
	`external_run_id` text,
	`summary` text,
	`started_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`ended_at` integer,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "ck_task_runs_status" CHECK("task_runs"."status" in ('running','succeeded','failed','interrupted')),
	CONSTRAINT "ck_task_runs_summary_length" CHECK("task_runs"."summary" is null or length("task_runs"."summary") <= 2000)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `task_runs_external_run_id_unique` ON `task_runs` (`external_run_id`);--> statement-breakpoint
CREATE INDEX `ix_task_runs_task_id` ON `task_runs` (`task_id`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_tasks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`status` text DEFAULT 'Todo' NOT NULL,
	`previous_status` text,
	`priority` text DEFAULT 'Medium' NOT NULL,
	`due_date` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`external_id` text,
	`active_detail` text,
	CONSTRAINT "ck_tasks_title_not_blank" CHECK(trim("__new_tasks"."title") <> ''),
	CONSTRAINT "ck_tasks_title_length" CHECK(length("__new_tasks"."title") <= 200),
	CONSTRAINT "ck_tasks_description_length" CHECK("__new_tasks"."description" is null or length("__new_tasks"."description") <= 2000),
	CONSTRAINT "ck_tasks_status" CHECK("__new_tasks"."status" in ('Todo','InProgress','Done')),
	CONSTRAINT "ck_tasks_previous_status" CHECK("__new_tasks"."previous_status" in ('Todo','InProgress')),
	CONSTRAINT "ck_tasks_previous_status_only_done" CHECK("__new_tasks"."status" = 'Done' or "__new_tasks"."previous_status" is null),
	CONSTRAINT "ck_tasks_priority" CHECK("__new_tasks"."priority" in ('Low','Medium','High')),
	CONSTRAINT "ck_tasks_source" CHECK("__new_tasks"."source" in ('manual','opencode')),
	CONSTRAINT "ck_tasks_active_detail_length" CHECK("__new_tasks"."active_detail" is null or length("__new_tasks"."active_detail") <= 500)
);
--> statement-breakpoint
INSERT INTO `__new_tasks`("id", "title", "description", "status", "previous_status", "priority", "due_date", "created_at", "updated_at") SELECT "id", "title", "description", "status", "previous_status", "priority", "due_date", "created_at", "updated_at" FROM `tasks`;--> statement-breakpoint
DROP TABLE `tasks`;--> statement-breakpoint
ALTER TABLE `__new_tasks` RENAME TO `tasks`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `ix_tasks_status` ON `tasks` (`status`);--> statement-breakpoint
CREATE INDEX `ix_tasks_due_date` ON `tasks` (`due_date`);--> statement-breakpoint
CREATE UNIQUE INDEX `ux_tasks_source_external_id` ON `tasks` (`source`,`external_id`);