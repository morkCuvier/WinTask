PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_tasks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`status` text DEFAULT 'Todo' NOT NULL,
	`previous_status` text,
	`priority` text DEFAULT 'Medium' NOT NULL,
	`start_date` text,
	`due_date` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`external_id` text,
	`project` text,
	`active_detail` text,
	CONSTRAINT "ck_tasks_title_not_blank" CHECK(trim("__new_tasks"."title") <> ''),
	CONSTRAINT "ck_tasks_title_length" CHECK(length("__new_tasks"."title") <= 200),
	CONSTRAINT "ck_tasks_description_length" CHECK("__new_tasks"."description" is null or length("__new_tasks"."description") <= 2000),
	CONSTRAINT "ck_tasks_status" CHECK("__new_tasks"."status" in ('Todo','InProgress','Done')),
	CONSTRAINT "ck_tasks_previous_status" CHECK("__new_tasks"."previous_status" in ('Todo','InProgress')),
	CONSTRAINT "ck_tasks_previous_status_only_done" CHECK("__new_tasks"."status" = 'Done' or "__new_tasks"."previous_status" is null),
	CONSTRAINT "ck_tasks_priority" CHECK("__new_tasks"."priority" in ('Low','Medium','High')),
	CONSTRAINT "ck_tasks_source" CHECK("__new_tasks"."source" in ('manual','opencode')),
	CONSTRAINT "ck_tasks_project_length" CHECK("__new_tasks"."project" is null or length("__new_tasks"."project") <= 100),
	CONSTRAINT "ck_tasks_active_detail_length" CHECK("__new_tasks"."active_detail" is null or length("__new_tasks"."active_detail") <= 500)
);
--> statement-breakpoint
INSERT INTO `__new_tasks`("id", "title", "description", "status", "previous_status", "priority", "start_date", "due_date", "created_at", "updated_at", "source", "external_id", "project", "active_detail") SELECT "id", "title", "description", "status", "previous_status", "priority", "start_date", "due_date", "created_at", "updated_at", "source", "external_id", NULL, "active_detail" FROM `tasks`;--> statement-breakpoint
DROP TABLE `tasks`;--> statement-breakpoint
ALTER TABLE `__new_tasks` RENAME TO `tasks`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
UPDATE `tasks` SET `project` = substr(trim(substr(`title`, instr(`title`, ' · ') + 3)), 1, 100) WHERE `source` = 'opencode' AND `project` IS NULL AND `title` LIKE 'OpenCode %' AND instr(`title`, ' · ') > 0 AND length(trim(substr(`title`, instr(`title`, ' · ') + 3))) > 0;--> statement-breakpoint
CREATE INDEX `ix_tasks_status` ON `tasks` (`status`);--> statement-breakpoint
CREATE INDEX `ix_tasks_start_date` ON `tasks` (`start_date`);--> statement-breakpoint
CREATE INDEX `ix_tasks_due_date` ON `tasks` (`due_date`);--> statement-breakpoint
CREATE INDEX `ix_tasks_source_external_id` ON `tasks` (`source`,`external_id`);--> statement-breakpoint
CREATE INDEX `ix_tasks_project` ON `tasks` (`project`);