ALTER TABLE artifacts ADD COLUMN content_bytes INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE artifacts SET content_bytes = LENGTH(CAST(content AS BLOB));
--> statement-breakpoint
CREATE INDEX artifacts_list_covering_idx ON artifacts(
  workspace_id,
  owner_id,
  updated_at DESC,
  id,
  slug,
  is_public,
  expires_at,
  type,
  title,
  current_version,
  created_at,
  teamspace_id,
  teamspace_folder_id
);
--> statement-breakpoint
CREATE INDEX artifacts_subpages_covering_idx ON artifacts(
  workspace_id,
  created_at,
  parent_id,
  updated_at DESC,
  id,
  slug,
  owner_id,
  type,
  title,
  is_public,
  expires_at,
  icon,
  require_verification,
  verify_domains,
  workspace_role,
  teamspace_id
) WHERE parent_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX artifacts_owner_usage_idx ON artifacts(owner_id, content_bytes, id);
--> statement-breakpoint
CREATE INDEX artifact_domain_shares_domain_idx ON artifact_domain_shares(domain, artifact_id);
