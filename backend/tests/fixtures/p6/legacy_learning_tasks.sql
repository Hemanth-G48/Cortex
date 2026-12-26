-- Pre-P6-20 learning_plans and learning_tasks (as at integration-p6 be0a7af4): no user_edited_at, no missed_count.
-- Synthetic rows only. Loaded into a temp copy by test_p6_learning_task_edits.py.
CREATE TABLE learning_plans (
	id INTEGER NOT NULL,
	user_id INTEGER NOT NULL,
	goal VARCHAR(300) NOT NULL,
	goal_key VARCHAR(60),
	description TEXT,
	resources_json TEXT,
	knowledge_json TEXT,
	plan_json TEXT,
	source_json TEXT,
	status VARCHAR(20),
	engine VARCHAR(20),
	schedule_json TEXT,
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP),
	generated_at DATETIME,
	PRIMARY KEY (id)
);
CREATE TABLE learning_tasks (
	id INTEGER NOT NULL,
	plan_id INTEGER NOT NULL,
	user_id INTEGER NOT NULL,
	phase INTEGER,
	phase_title VARCHAR(120),
	sort_order INTEGER,
	title VARCHAR(300) NOT NULL,
	description TEXT,
	resource_title VARCHAR(300),
	resource_url VARCHAR(600),
	resource_type VARCHAR(30),
	difficulty VARCHAR(30),
	est_time VARCHAR(60),
	topics_json TEXT,
	skills_json TEXT,
	prerequisites_json TEXT,
	source_crawled BOOLEAN,
	resource_id INTEGER,
	path_id INTEGER,
	done BOOLEAN,
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP),
	PRIMARY KEY (id)
);
INSERT INTO "learning_plans" VALUES(1,1,'Synthetic goal',NULL,NULL,NULL,NULL,NULL,NULL,'generated','deterministic',NULL,'2026-12-10 10:00:00','2026-12-10 10:00:00');
INSERT INTO "learning_tasks" VALUES(1,1,1,1,'Phase 1',0,'Read chapter one',NULL,NULL,NULL,'reading',NULL,'30m','[]','[]','[]',0,NULL,NULL,0,'2026-12-10 10:00:00');
INSERT INTO "learning_tasks" VALUES(2,1,1,1,'Phase 1',1,'Do lab one',NULL,NULL,NULL,'lab',NULL,'1h','[]','[]','[]',0,NULL,NULL,1,'2026-12-10 10:00:00');
INSERT INTO "learning_tasks" VALUES(3,1,1,2,'Phase 2',0,'Project',NULL,NULL,NULL,'project',NULL,'2h','[]','[]','[]',0,NULL,NULL,0,'2026-12-10 10:00:00');
CREATE INDEX ix_learning_tasks_plan_id ON learning_tasks (plan_id);
CREATE INDEX ix_learning_tasks_user_id ON learning_tasks (user_id);
CREATE INDEX ix_learning_tasks_id ON learning_tasks (id);
