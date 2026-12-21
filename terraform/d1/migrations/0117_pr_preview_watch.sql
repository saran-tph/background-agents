CREATE TABLE pr_preview_watch (
  session_id  TEXT    NOT NULL,
  pr_number   INTEGER NOT NULL,
  repo_owner  TEXT    NOT NULL,
  repo_name   TEXT    NOT NULL,
  head_sha    TEXT    NOT NULL,
  channel     TEXT    NOT NULL,
  thread_ts   TEXT    NOT NULL,
  status      TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'announced', 'expired')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, pr_number)
);

CREATE INDEX pr_preview_watch_pending ON pr_preview_watch (created_at) WHERE status = 'pending';
