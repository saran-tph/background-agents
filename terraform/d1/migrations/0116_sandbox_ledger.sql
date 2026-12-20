CREATE TABLE sandbox_ledger (
  id                  TEXT    PRIMARY KEY,
  session_id          TEXT    NOT NULL,
  repo                TEXT,
  provider            TEXT    NOT NULL,
  started_at          INTEGER NOT NULL,
  ready_at            INTEGER,
  ended_at            INTEGER,
  end_reason          TEXT    CHECK (end_reason IS NULL OR end_reason IN (
    'done_idle_timeout', 'stop_requested', 'session_ended', 'spawn_failed', 'error',
    'ttl', 'reconciler_idle', 'restored_replaced', 'unknown')),
  ended_by            TEXT,
  last_activity_at    INTEGER,
  stop_failed         INTEGER NOT NULL DEFAULT 0,
  cost_estimate_usd   REAL,
  updated_at          INTEGER NOT NULL
);

CREATE INDEX sandbox_ledger_open ON sandbox_ledger (started_at) WHERE ended_at IS NULL;

CREATE INDEX sandbox_ledger_session ON sandbox_ledger (session_id);
