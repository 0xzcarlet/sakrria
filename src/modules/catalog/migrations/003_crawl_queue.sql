CREATE TABLE crawl_runs (
 id uuid PRIMARY KEY, source_id varchar(63) NOT NULL REFERENCES sources(id),
 start_url varchar(2048) NOT NULL, options jsonb NOT NULL CHECK(jsonb_typeof(options)='object'),
 state varchar(24) NOT NULL CHECK(state IN('discovering','running','paused','complete','partial','with_errors','cancelled')),
 discovery_complete boolean NOT NULL DEFAULT false,
 coordinator_id uuid, leased_until timestamptz(3), next_request_at timestamptz(3),
 started_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(), finished_at timestamptz(3),
 last_error varchar(1024)
);
CREATE UNIQUE INDEX crawl_one_active_source ON crawl_runs(source_id) WHERE state IN('discovering','running','paused');
CREATE TABLE crawl_jobs (
 id uuid PRIMARY KEY, run_id uuid NOT NULL REFERENCES crawl_runs(id) ON DELETE CASCADE,
 source_id varchar(63) NOT NULL REFERENCES sources(id), novel_url varchar(2048) NOT NULL,
 ordinal integer NOT NULL CHECK(ordinal>=0),
 state varchar(24) NOT NULL DEFAULT 'queued' CHECK(state IN('queued','running','waiting_verification','retry_wait','done','unchanged','partial','metadata_only','failed','cancelled')),
 worker_id varchar(63), lease_version bigint NOT NULL DEFAULT 0 CHECK(lease_version>=0),
 leased_until timestamptz(3), heartbeat_at timestamptz(3), available_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 failure_count smallint NOT NULL DEFAULT 0 CHECK(failure_count>=0),
 progress jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(progress)='object'),
 last_error varchar(1024), started_at timestamptz(3), finished_at timestamptz(3),
 UNIQUE(run_id,source_id,novel_url)
);
CREATE UNIQUE INDEX crawl_one_owner_novel ON crawl_jobs(source_id,novel_url) WHERE state IN('running','waiting_verification');
CREATE INDEX crawl_jobs_claim ON crawl_jobs(run_id,available_at,ordinal) WHERE state IN('queued','retry_wait');
CREATE INDEX crawl_jobs_expiry ON crawl_jobs(leased_until) WHERE state IN('running','waiting_verification');
