-- Host apps (DASHBOARDS_PRD.md §4): products that embed Open Artifact and sign
-- their people in. A host's people are keyed by (host, sub), never merged with
-- another account by email. Assertions and launch tokens are single use, so
-- every jti seen is kept until it would have expired anyway.

CREATE TABLE `host_apps` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`jwks_url` text,
	`public_key` text,
	`hs256_secret` text,
	`allowed_workspaces` text DEFAULT '[]' NOT NULL,
	`allowed_origins` text DEFAULT '[]' NOT NULL,
	`data_endpoint` text,
	`scopes` text DEFAULT '[]' NOT NULL,
	`role_map` text DEFAULT '{}' NOT NULL,
	`disabled_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `host_identities` (
	`host_id` text NOT NULL,
	`sub` text NOT NULL,
	`user_id` text NOT NULL,
	`email` text,
	`name` text,
	`created_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	PRIMARY KEY(`host_id`, `sub`),
	FOREIGN KEY (`host_id`) REFERENCES `host_apps`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `host_identities_user_idx` ON `host_identities` (`user_id`);
--> statement-breakpoint
CREATE TABLE `host_jtis` (
	`host_id` text NOT NULL,
	`jti` text NOT NULL,
	`expires_at` text NOT NULL,
	PRIMARY KEY(`host_id`, `jti`)
);
--> statement-breakpoint
CREATE INDEX `host_jtis_expires_idx` ON `host_jtis` (`expires_at`);
--> statement-breakpoint
CREATE TABLE `host_access_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`host_id` text NOT NULL,
	`user_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`scopes` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`revoked_at` text,
	FOREIGN KEY (`host_id`) REFERENCES `host_apps`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `host_access_tokens_hash_idx` ON `host_access_tokens` (`token_hash`);
--> statement-breakpoint
CREATE INDEX `host_access_tokens_user_idx` ON `host_access_tokens` (`host_id`,`user_id`);
--> statement-breakpoint
ALTER TABLE `users` ADD `host_id` text;
--> statement-breakpoint
ALTER TABLE `auth_sessions` ADD `host_id` text;
