CREATE TABLE feature_flags (
  key         TEXT    NOT NULL PRIMARY KEY,
  enabled     INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  changed_by  TEXT    NOT NULL,
  changed_at  INTEGER NOT NULL,
  note        TEXT
);

CREATE TABLE feature_flag_events (
  id           TEXT    NOT NULL PRIMARY KEY,
  key          TEXT    NOT NULL,
  old_enabled  INTEGER CHECK (old_enabled IS NULL OR old_enabled IN (0, 1)),
  new_enabled  INTEGER NOT NULL CHECK (new_enabled IN (0, 1)),
  changed_by   TEXT    NOT NULL,
  changed_at   INTEGER NOT NULL,
  via          TEXT    NOT NULL CHECK (via IN ('web', 'mcp')),
  note         TEXT
);

CREATE INDEX feature_flag_events_key_changed_at ON feature_flag_events (key, changed_at);
CREATE INDEX feature_flag_events_actor_changed_at ON feature_flag_events (changed_by, changed_at);
