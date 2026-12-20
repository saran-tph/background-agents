CREATE TABLE session_create_guards (
  guard_key   TEXT    PRIMARY KEY,
  session_id  TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);
