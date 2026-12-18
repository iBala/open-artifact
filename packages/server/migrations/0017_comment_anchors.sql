-- Foundation (DASHBOARDS_PRD.md F6): a thread's place becomes {kind, target,
-- data}, which any artifact type can use. The old per-kind columns move into
-- it: a Markdown passage ('text') becomes kind 'heading' with the heading id as
-- target; an HTML element keeps kind 'element' with its id as target; a doc
-- block keeps kind 'block' with the block id as target.

ALTER TABLE `comment_threads` ADD `anchor_target` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `comment_threads` ADD `anchor_data` text DEFAULT '{}' NOT NULL;
--> statement-breakpoint
UPDATE `comment_threads` SET
  `anchor_kind` = 'heading',
  `anchor_target` = COALESCE(`anchor_heading_id`, ''),
  `anchor_data` = json_object('snippet', COALESCE(`anchor_snippet`, ''), 'occurrence', COALESCE(`anchor_occurrence`, 0))
WHERE `anchor_kind` = 'text';
--> statement-breakpoint
UPDATE `comment_threads` SET
  `anchor_target` = COALESCE(`anchor_element_id`, ''),
  `anchor_data` = json_object(
    'snippet', COALESCE(`anchor_snippet`, ''),
    'path', COALESCE(`anchor_element_path`, ''),
    'tag', COALESCE(`anchor_element_tag`, ''),
    'text', COALESCE(`anchor_element_text`, '')
  )
WHERE `anchor_kind` = 'element';
--> statement-breakpoint
UPDATE `comment_threads` SET
  `anchor_target` = COALESCE(`anchor_block_id`, ''),
  `anchor_data` = json_object('snippet', COALESCE(`anchor_snippet`, ''), 'from', `anchor_from`, 'to', `anchor_to`)
WHERE `anchor_kind` = 'block';
--> statement-breakpoint
UPDATE `comment_threads` SET `anchor_data` = json_object('snippet', `anchor_snippet`)
WHERE `anchor_kind` = 'document' AND `anchor_snippet` IS NOT NULL;
--> statement-breakpoint
ALTER TABLE `comment_threads` DROP COLUMN `anchor_heading_id`;
--> statement-breakpoint
ALTER TABLE `comment_threads` DROP COLUMN `anchor_snippet`;
--> statement-breakpoint
ALTER TABLE `comment_threads` DROP COLUMN `anchor_element_id`;
--> statement-breakpoint
ALTER TABLE `comment_threads` DROP COLUMN `anchor_element_path`;
--> statement-breakpoint
ALTER TABLE `comment_threads` DROP COLUMN `anchor_element_tag`;
--> statement-breakpoint
ALTER TABLE `comment_threads` DROP COLUMN `anchor_element_text`;
--> statement-breakpoint
ALTER TABLE `comment_threads` DROP COLUMN `anchor_occurrence`;
--> statement-breakpoint
ALTER TABLE `comment_threads` DROP COLUMN `anchor_block_id`;
--> statement-breakpoint
ALTER TABLE `comment_threads` DROP COLUMN `anchor_from`;
--> statement-breakpoint
ALTER TABLE `comment_threads` DROP COLUMN `anchor_to`;
--> statement-breakpoint
CREATE INDEX `comment_threads_anchor_idx` ON `comment_threads` (`artifact_id`,`anchor_kind`,`anchor_target`);
