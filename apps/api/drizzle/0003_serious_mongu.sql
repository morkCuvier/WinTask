DROP INDEX `ux_tasks_source_external_id`;--> statement-breakpoint
ALTER TABLE `tasks` ADD `start_date` text;--> statement-breakpoint
UPDATE `tasks` SET `start_date` = strftime('%Y-%m-%d', `created_at` / 1000, 'unixepoch', 'localtime') WHERE `start_date` IS NULL;--> statement-breakpoint
CREATE INDEX `ix_tasks_start_date` ON `tasks` (`start_date`);--> statement-breakpoint
CREATE INDEX `ix_tasks_source_external_id` ON `tasks` (`source`,`external_id`);