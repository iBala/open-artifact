CREATE TABLE `teamspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text DEFAULT 'wsp_default' NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`icon` text,
	`color` text,
	`default_role` text DEFAULT 'editor' NOT NULL,
	`auto_join_domain` text,
	`allow_public` integer DEFAULT 1 NOT NULL,
	`created_by` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `teamspaces_workspace_idx` ON `teamspaces` (`workspace_id`);
--> statement-breakpoint
CREATE INDEX `teamspaces_auto_join_idx` ON `teamspaces` (`auto_join_domain`);
--> statement-breakpoint
CREATE TABLE `teamspace_members` (
	`id` text PRIMARY KEY NOT NULL,
	`teamspace_id` text NOT NULL,
	`email` text NOT NULL,
	`user_id` text,
	`role` text DEFAULT 'editor' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`teamspace_id`) REFERENCES `teamspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `teamspace_members_ts_email_unique` ON `teamspace_members` (`teamspace_id`,`email`);
--> statement-breakpoint
CREATE UNIQUE INDEX `teamspace_members_ts_user_unique` ON `teamspace_members` (`teamspace_id`,`user_id`) WHERE `user_id` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `teamspace_members_user_idx` ON `teamspace_members` (`user_id`);
--> statement-breakpoint
CREATE INDEX `teamspace_members_email_idx` ON `teamspace_members` (`email`);
--> statement-breakpoint
CREATE TABLE `teamspace_folders` (
	`id` text PRIMARY KEY NOT NULL,
	`teamspace_id` text NOT NULL,
	`parent_id` text,
	`name` text NOT NULL,
	`icon` text,
	`color` text,
	`position` integer DEFAULT 0 NOT NULL,
	`created_by` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`teamspace_id`) REFERENCES `teamspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_id`) REFERENCES `teamspace_folders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `teamspace_folders_ts_idx` ON `teamspace_folders` (`teamspace_id`,`parent_id`,`position`);
--> statement-breakpoint
ALTER TABLE `artifacts` ADD `teamspace_id` text REFERENCES `teamspaces`(`id`) ON DELETE set null;
--> statement-breakpoint
ALTER TABLE `artifacts` ADD `teamspace_folder_id` text REFERENCES `teamspace_folders`(`id`) ON DELETE set null;
--> statement-breakpoint
CREATE INDEX `artifacts_teamspace_idx` ON `artifacts` (`teamspace_id`,`teamspace_folder_id`);
--> statement-breakpoint
DROP TRIGGER IF EXISTS `artifacts_follow_owner_deletion`;
--> statement-breakpoint
CREATE TRIGGER `artifacts_follow_owner_deletion`
AFTER DELETE ON `users`
FOR EACH ROW
BEGIN
  DELETE FROM `artifacts` WHERE `owner_id` = OLD.`id` AND `teamspace_id` IS NULL;
END;
