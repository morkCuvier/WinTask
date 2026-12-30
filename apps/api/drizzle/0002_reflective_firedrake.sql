CREATE TABLE `task_worklogs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`title` text NOT NULL,
	`achieved` text NOT NULL,
	`how` text DEFAULT '' NOT NULL,
	`files_json` text DEFAULT '[]' NOT NULL,
	`tools_json` text DEFAULT '[]' NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`session_id` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "ck_task_worklogs_source" CHECK("task_worklogs"."source" in ('opencode-summary','manual','mcp','opencode-tool')),
	CONSTRAINT "ck_task_worklogs_title_length" CHECK(length("task_worklogs"."title") <= 200),
	CONSTRAINT "ck_task_worklogs_achieved_length" CHECK(length("task_worklogs"."achieved") <= 2000),
	CONSTRAINT "ck_task_worklogs_how_length" CHECK(length("task_worklogs"."how") <= 2000)
);
--> statement-breakpoint
CREATE INDEX `ix_task_worklogs_task_id` ON `task_worklogs` (`task_id`);