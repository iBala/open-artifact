-- Docs, part two: page settings, sub-pages and verified links on artifacts;
-- block anchors and AI state on comments; reactions, templates, doc links,
-- verified readers, instance settings and AI usage.

CREATE TABLE `ai_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`artifact_id` text,
	`feature` text NOT NULL,
	`model` text NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ai_usage_user_idx` ON `ai_usage` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `comment_reactions` (
	`id` text PRIMARY KEY NOT NULL,
	`comment_id` text NOT NULL,
	`user_id` text NOT NULL,
	`emoji` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`comment_id`) REFERENCES `comments`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `comment_reactions_unique` ON `comment_reactions` (`comment_id`,`user_id`,`emoji`);--> statement-breakpoint
CREATE TABLE `doc_links` (
	`source_id` text NOT NULL,
	`target_id` text NOT NULL,
	PRIMARY KEY(`source_id`, `target_id`),
	FOREIGN KEY (`source_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `doc_links_target_idx` ON `doc_links` (`target_id`);--> statement-breakpoint
CREATE TABLE `instance_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `reader_passes` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`artifact_id` text NOT NULL,
	`email` text NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `reader_passes_artifact_idx` ON `reader_passes` (`artifact_id`);--> statement-breakpoint
CREATE TABLE `templates` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`category` text NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`body` text NOT NULL,
	`fields` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `templates_owner_idx` ON `templates` (`owner_id`);--> statement-breakpoint
CREATE TABLE `verified_reads` (
	`id` text PRIMARY KEY NOT NULL,
	`artifact_id` text NOT NULL,
	`email` text NOT NULL,
	`verified_at` text NOT NULL,
	`last_opened_at` text NOT NULL,
	`open_count` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `verified_reads_unique` ON `verified_reads` (`artifact_id`,`email`);--> statement-breakpoint
ALTER TABLE `artifact_versions` ADD `reason` text;--> statement-breakpoint
ALTER TABLE `artifact_versions` ADD `created_by_user_id` text REFERENCES users(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `artifact_versions` ADD `label` text;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `require_verification` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `verify_domains` text;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `block_copy` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `parent_id` text REFERENCES artifacts(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `icon` text;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `page_settings` text;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `ai_edit_mode` text DEFAULT 'suggest' NOT NULL;--> statement-breakpoint
CREATE INDEX `artifacts_parent_idx` ON `artifacts` (`parent_id`);--> statement-breakpoint
ALTER TABLE `comment_threads` ADD `anchor_block_id` text;--> statement-breakpoint
ALTER TABLE `comment_threads` ADD `anchor_from` integer;--> statement-breakpoint
ALTER TABLE `comment_threads` ADD `anchor_to` integer;--> statement-breakpoint
ALTER TABLE `comment_threads` ADD `ai_state` text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE `comment_threads` ADD `ai_for_user_id` text REFERENCES users(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `comments` ADD `author_kind` text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE `comments` ADD `author_label` text;