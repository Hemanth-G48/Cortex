-- Pre-Phase-6 learning_events table (as at integration-cortex 0b22d01): no provenance columns.
-- Synthetic rows only. Loaded into a temp copy by test_p6_learning_event_migration.py.
CREATE TABLE learning_events (
	id INTEGER NOT NULL,
	user_id INTEGER NOT NULL,
	topic_id INTEGER,
	event_type VARCHAR(20) NOT NULL,
	value FLOAT,
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id)
);
INSERT INTO "learning_events" VALUES(1,1,1,'quiz',0.8,'2026-12-10 10:00:00');
INSERT INTO "learning_events" VALUES(2,1,1,'session',25.0,'2026-12-11 09:00:00');
INSERT INTO "learning_events" VALUES(3,1,NULL,'study',45.0,'2026-12-12 18:30:00');
CREATE INDEX ix_learning_events_event_type ON learning_events (event_type);
CREATE INDEX ix_learning_user_topic_created ON learning_events (user_id, topic_id, created_at);
CREATE INDEX ix_learning_events_topic_id ON learning_events (topic_id);
CREATE INDEX ix_learning_events_id ON learning_events (id);
CREATE INDEX ix_learning_events_user_id ON learning_events (user_id);
