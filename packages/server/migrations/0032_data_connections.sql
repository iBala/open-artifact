CREATE TABLE data_connections (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  teamspace_id TEXT REFERENCES teamspaces(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  base_url TEXT,
  auth_type TEXT NOT NULL DEFAULT 'none',
  auth_header TEXT,
  secret_enc TEXT,
  config_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX data_connections_workspace_idx ON data_connections(workspace_id, status);
--> statement-breakpoint
CREATE INDEX data_connections_teamspace_idx ON data_connections(teamspace_id);
--> statement-breakpoint
CREATE TABLE dataset_sync_runs (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL,
  connection_id TEXT REFERENCES data_connections(id) ON DELETE SET NULL,
  trigger TEXT NOT NULL,
  status TEXT NOT NULL,
  row_count INTEGER,
  version INTEGER,
  error_message TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
--> statement-breakpoint
CREATE INDEX dataset_sync_runs_lookup_idx ON dataset_sync_runs(artifact_id, dataset_id, started_at DESC);
--> statement-breakpoint
CREATE INDEX dataset_sync_runs_status_idx ON dataset_sync_runs(status, started_at);
