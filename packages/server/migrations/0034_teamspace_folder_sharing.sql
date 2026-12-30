CREATE TABLE `teamspace_folder_domain_shares` (
	`id` text PRIMARY KEY NOT NULL,
	`folder_id` text NOT NULL,
	`domain` text NOT NULL,
	`role` text DEFAULT 'viewer' NOT NULL,
	`created_at` text NOT NULL,
	`created_by_user_id` text,
	FOREIGN KEY (`folder_id`) REFERENCES `teamspace_folders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `teamspace_folder_domain_shares_folder_domain_idx` ON `teamspace_folder_domain_shares` (`folder_id`,`domain`);--> statement-breakpoint
CREATE INDEX `teamspace_folder_domain_shares_domain_idx` ON `teamspace_folder_domain_shares` (`domain`);--> statement-breakpoint
CREATE TABLE `teamspace_folder_shares` (
	`id` text PRIMARY KEY NOT NULL,
	`folder_id` text NOT NULL,
	`email` text NOT NULL,
	`user_id` text,
	`role` text DEFAULT 'viewer' NOT NULL,
	`created_at` text NOT NULL,
	`created_by_user_id` text,
	`notified_at` text,
	FOREIGN KEY (`folder_id`) REFERENCES `teamspace_folders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `teamspace_folder_shares_folder_email_idx` ON `teamspace_folder_shares` (`folder_id`,`email`);--> statement-breakpoint
CREATE INDEX `teamspace_folder_shares_email_idx` ON `teamspace_folder_shares` (`email`);--> statement-breakpoint
ALTER TABLE `teamspace_folders` ADD `is_public` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `teamspace_folders` ADD `expires_at` text;
