-- Workspaces (DASHBOARDS_PRD.md §4): the tenants inside an instance. Every
-- artifact, folder and template belongs to one. An existing install gets one
-- default workspace that everybody belongs to, holding everything that exists,
-- so nothing changes for the people already using it.

CREATE TABLE `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`is_default` integer DEFAULT 0 NOT NULL,
	`open_membership` integer DEFAULT 0 NOT NULL,
	`allow_public` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `workspace_members` (
	`workspace_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `user_id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `workspace_members_user_idx` ON `workspace_members` (`user_id`);
--> statement-breakpoint
INSERT INTO `workspaces` (`id`, `name`, `is_default`, `open_membership`, `allow_public`, `created_at`, `updated_at`)
VALUES ('wsp_default', 'Default', 1, 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
--> statement-breakpoint
INSERT INTO `workspace_members` (`workspace_id`, `user_id`, `role`, `created_at`)
SELECT 'wsp_default', `id`, 'member', `created_at` FROM `users` WHERE `deleted_at` IS NULL;
--> statement-breakpoint
ALTER TABLE `artifacts` ADD `workspace_id` text DEFAULT 'wsp_default' NOT NULL;
--> statement-breakpoint
ALTER TABLE `artifacts` ADD `workspace_role` text;
--> statement-breakpoint
CREATE INDEX `artifacts_workspace_idx` ON `artifacts` (`workspace_id`,`owner_id`);
--> statement-breakpoint
ALTER TABLE `folders` ADD `workspace_id` text DEFAULT 'wsp_default' NOT NULL;
--> statement-breakpoint
ALTER TABLE `templates` ADD `workspace_id` text DEFAULT 'wsp_default' NOT NULL;
--> statement-breakpoint
ALTER TABLE `auth_sessions` ADD `workspace_id` text;
