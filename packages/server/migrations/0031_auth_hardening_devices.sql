ALTER TABLE `mcp_connections` ADD `expires_at` text;
--> statement-breakpoint
ALTER TABLE `mcp_connections` ADD `last_seen_at` text;
--> statement-breakpoint
ALTER TABLE `mcp_connections` ADD `device_id` text;
--> statement-breakpoint
ALTER TABLE `mcp_connections` ADD `os` text;
--> statement-breakpoint
ALTER TABLE `mcp_connections` ADD `hostname` text;
--> statement-breakpoint
ALTER TABLE `mcp_connections` ADD `client_name` text;
--> statement-breakpoint
ALTER TABLE `api_tokens` ADD `device_id` text;
--> statement-breakpoint
ALTER TABLE `api_tokens` ADD `os` text;
--> statement-breakpoint
ALTER TABLE `api_tokens` ADD `hostname` text;
--> statement-breakpoint
ALTER TABLE `api_tokens` ADD `client_name` text;
--> statement-breakpoint
ALTER TABLE `device_codes` ADD `device_id` text;
--> statement-breakpoint
ALTER TABLE `device_codes` ADD `os` text;
--> statement-breakpoint
ALTER TABLE `device_codes` ADD `hostname` text;
--> statement-breakpoint
ALTER TABLE `device_codes` ADD `client_name` text;
