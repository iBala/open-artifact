-- Pull refresh (DASHBOARDS_PRD.md §5): each host publishes the logical
-- datasets its data endpoint serves, with a JSON Schema for each one's params,
-- and says whether people who did not sign in through it may pull its data.

ALTER TABLE `host_apps` ADD `datasets` text DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE `host_apps` ADD `allow_oa_viewers` integer DEFAULT 0 NOT NULL;
