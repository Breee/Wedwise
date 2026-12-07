-- no_idle marks sessions that do not end when unused (guest accounts).
ALTER TABLE sessions ADD COLUMN no_idle INTEGER NOT NULL DEFAULT 0;
