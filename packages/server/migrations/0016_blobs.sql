-- Foundation (DASHBOARDS_PRD.md F5 and F2): content-addressed blobs with
-- references recorded per artifact version, and the idempotency keys of the
-- ops kernel. Existing uploads become blobs, each referenced by its asset.

CREATE TABLE `blobs` (
	`sha256` text PRIMARY KEY NOT NULL,
	`bytes` integer NOT NULL,
	`content_type` text NOT NULL,
	`created_at` text NOT NULL
);

--> statement-breakpoint
CREATE TABLE `blob_refs` (
	`id` text PRIMARY KEY NOT NULL,
	`blob_sha256` text NOT NULL,
	`artifact_id` text NOT NULL,
	`kind` text NOT NULL,
	`ref_id` text NOT NULL,
	`version` integer DEFAULT 0 NOT NULL,
	`pinned` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`blob_sha256`) REFERENCES `blobs`(`sha256`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade
);

--> statement-breakpoint
CREATE UNIQUE INDEX `blob_refs_unique` ON `blob_refs` (`artifact_id`,`kind`,`ref_id`,`version`,`blob_sha256`);
--> statement-breakpoint
CREATE INDEX `blob_refs_blob_idx` ON `blob_refs` (`blob_sha256`);
--> statement-breakpoint
CREATE TABLE `op_idempotency` (
	`artifact_id` text NOT NULL,
	`user_id` text NOT NULL,
	`key` text NOT NULL,
	`request_hash` text NOT NULL,
	`response` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`artifact_id`, `user_id`, `key`),
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

--> statement-breakpoint
CREATE INDEX `op_idempotency_created_idx` ON `op_idempotency` (`created_at`);
--> statement-breakpoint
INSERT INTO `blobs` (`sha256`, `bytes`, `content_type`, `created_at`)
SELECT `sha256`, MAX(`bytes`), MIN(`content_type`), MIN(`created_at`) FROM `assets` GROUP BY `sha256`;
--> statement-breakpoint
INSERT INTO `blob_refs` (`id`, `blob_sha256`, `artifact_id`, `kind`, `ref_id`, `version`, `pinned`, `created_at`)
SELECT 'bref_' || `id`, `sha256`, `artifact_id`, 'asset', `id`, 0, 0, `created_at` FROM `assets`;
