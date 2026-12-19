-- Brands: a company's letterhead details, logo, colour, font, footer and
-- watermark, kept once and applied to docs. Owned by a person in a workspace;
-- a workspace admin can share one with every member.

CREATE TABLE `brands` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`shared` integer DEFAULT 0 NOT NULL,
	`name` text NOT NULL,
	`tagline` text DEFAULT '' NOT NULL,
	`address` text DEFAULT '' NOT NULL,
	`contact` text DEFAULT '' NOT NULL,
	`website` text DEFAULT '' NOT NULL,
	`color` text DEFAULT '#3141F5' NOT NULL,
	`font` text DEFAULT 'sans' NOT NULL,
	`header_style` text DEFAULT 'modern' NOT NULL,
	`footer_text` text DEFAULT '' NOT NULL,
	`watermark_text` text DEFAULT '' NOT NULL,
	`logo` blob,
	`logo_type` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `brands_workspace_idx` ON `brands` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `brands_owner_idx` ON `brands` (`owner_id`);