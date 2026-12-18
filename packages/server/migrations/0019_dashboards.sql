-- Dashboards (DASHBOARDS_PRD.md §1–§3): datasets as immutable versions whose
-- rows live in gzipped blobs (F5), and the search index find_dashboards reads.
-- A dashboard's structure is its Y.Doc (artifact_ydoc); nothing here holds rows.

CREATE TABLE `datasets` (
	`artifact_id` text NOT NULL,
	`dataset_id` text NOT NULL,
	`name` text NOT NULL,
	`access` text DEFAULT 'shared' NOT NULL,
	`latest_version` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`artifact_id`, `dataset_id`),
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `dataset_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`artifact_id` text NOT NULL,
	`dataset_id` text NOT NULL,
	`version` integer NOT NULL,
	`schema` text NOT NULL,
	`row_count` integer DEFAULT 0 NOT NULL,
	`bytes` integer DEFAULT 0 NOT NULL,
	`as_of` text,
	`access` text DEFAULT 'shared' NOT NULL,
	`source` text,
	`key` text,
	`blob_sha256` text,
	`state` text DEFAULT 'stored' NOT NULL,
	`created_by_user_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`blob_sha256`) REFERENCES `blobs`(`sha256`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `dataset_versions_unique` ON `dataset_versions` (`artifact_id`,`dataset_id`,`version`);
--> statement-breakpoint
CREATE INDEX `dataset_versions_blob_idx` ON `dataset_versions` (`blob_sha256`);
--> statement-breakpoint
CREATE VIRTUAL TABLE `dashboard_search` USING fts5(
	`artifact_id` UNINDEXED,
	`title`,
	`description`,
	`tags`,
	`metrics`,
	`dimensions`,
	tokenize = 'unicode61 remove_diacritics 2'
);
