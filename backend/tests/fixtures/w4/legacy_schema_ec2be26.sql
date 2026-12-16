-- Pre-W4 schema snapshot (base commit ec2be26) with seeded rows for migration tests.
-- Generated from the base models into a throwaway SQLite file. Not a copy of student_os.db.
BEGIN TRANSACTION;
CREATE TABLE curriculum_courses (
	id INTEGER NOT NULL, 
	institution_id INTEGER NOT NULL, 
	name VARCHAR(200) NOT NULL, 
	code VARCHAR(50) NOT NULL, 
	description TEXT, 
	duration INTEGER, 
	is_active BOOLEAN, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_curriculum_course_institution_code UNIQUE (institution_id, code), 
	FOREIGN KEY(institution_id) REFERENCES institutions (id)
);
INSERT INTO "curriculum_courses" VALUES(1,1,'Legacy Programme','LEG',NULL,NULL,NULL,'2026-12-16 05:56:47');
CREATE TABLE curriculum_subjects (
	id INTEGER NOT NULL, 
	program_id INTEGER NOT NULL, 
	name VARCHAR(200) NOT NULL, 
	code VARCHAR(50) NOT NULL, 
	semester INTEGER, 
	semester_label VARCHAR(50), 
	credits INTEGER, 
	description TEXT, 
	is_active BOOLEAN, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_curriculum_subject_program_code UNIQUE (program_id, code), 
	FOREIGN KEY(program_id) REFERENCES curriculum_courses (id)
);
INSERT INTO "curriculum_subjects" VALUES(1,1,'Operating Systems','OS',1,NULL,NULL,NULL,NULL,'2026-12-16 05:56:47');
CREATE TABLE learning_events (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	topic_id INTEGER, 
	event_type VARCHAR(20) NOT NULL, 
	value FLOAT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(topic_id) REFERENCES topics (id)
);
INSERT INTO "learning_events" VALUES(1,1,1,'quiz',0.8,'2026-12-10 10:00:00');
CREATE TABLE revision_schedule (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	topic_id INTEGER NOT NULL, 
	interval_days INTEGER, 
	ease FLOAT, 
	repetitions INTEGER, 
	due_date DATETIME NOT NULL, 
	last_reviewed_at DATETIME, 
	stability FLOAT, 
	difficulty FLOAT, 
	state INTEGER, 
	step INTEGER, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_revision_user_topic UNIQUE (user_id, topic_id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(topic_id) REFERENCES topics (id)
);
INSERT INTO "revision_schedule" VALUES(1,1,1,8,2.6,2,'2026-12-20 00:00:00','2026-12-12 09:00:00',8.2956,5.0,2,NULL);
CREATE TABLE topic_dependencies (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	subject_id INTEGER NOT NULL, 
	prereq_topic_id INTEGER NOT NULL, 
	postreq_topic_id INTEGER NOT NULL, 
	weight FLOAT, 
	provenance VARCHAR(10), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_topic_dep_pair UNIQUE (user_id, prereq_topic_id, postreq_topic_id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(subject_id) REFERENCES curriculum_subjects (id), 
	FOREIGN KEY(prereq_topic_id) REFERENCES topics (id), 
	FOREIGN KEY(postreq_topic_id) REFERENCES topics (id)
);
INSERT INTO "topic_dependencies" VALUES(1,1,1,1,2,NULL,NULL,'2026-12-16 05:56:47');
CREATE TABLE topics (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	subject_id INTEGER NOT NULL, 
	unit_id INTEGER, 
	name VARCHAR(200) NOT NULL, 
	normalized_name VARCHAR(200) NOT NULL, 
	bloom_level VARCHAR(30), 
	difficulty VARCHAR(1), 
	difficulty_confidence FLOAT, 
	first_pass_mins INTEGER, 
	review_mins INTEGER, 
	mastery_mins INTEGER, 
	outcomes TEXT, 
	status VARCHAR(20), 
	mastery_score FLOAT, 
	mastery_classification VARCHAR(10), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_topic_user_subject_name UNIQUE (user_id, subject_id, normalized_name), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(subject_id) REFERENCES curriculum_subjects (id), 
	FOREIGN KEY(unit_id) REFERENCES curriculum_units (id)
);
INSERT INTO "topics" VALUES(1,1,1,NULL,'Paging','paging',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'confirmed',0.62,'medium','2026-12-16 05:56:47');
INSERT INTO "topics" VALUES(2,1,1,NULL,'Scheduling','scheduling',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'confirmed',0.0,'unknown','2026-12-16 05:56:47');
CREATE TABLE users (
	id INTEGER NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	avatar VARCHAR(255), 
	avatar_class VARCHAR(50), 
	current_level INTEGER, 
	current_streak INTEGER, 
	total_xp INTEGER, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	current_weight FLOAT, 
	initial_weight FLOAT, 
	target_weight FLOAT, 
	membership_status VARCHAR(50), 
	next_payment_date DATE, 
	username VARCHAR(100), 
	email VARCHAR(255), 
	password_hash VARCHAR(255), 
	role VARCHAR(20), 
	is_admin BOOLEAN, 
	institution_id INTEGER, 
	program_id INTEGER, 
	prefs_json TEXT, 
	pacing_multiplier FLOAT, 
	PRIMARY KEY (id), 
	FOREIGN KEY(institution_id) REFERENCES institutions (id), 
	FOREIGN KEY(program_id) REFERENCES curriculum_courses (id)
);
INSERT INTO "users" VALUES(1,'Legacy Owner',NULL,NULL,NULL,NULL,NULL,'2026-12-16 05:56:47',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
CREATE INDEX ix_curriculum_courses_id ON curriculum_courses (id);
CREATE INDEX ix_curriculum_subjects_id ON curriculum_subjects (id);
CREATE INDEX ix_users_id ON users (id);
CREATE INDEX ix_topics_id ON topics (id);
CREATE INDEX ix_topics_subject_id ON topics (subject_id);
CREATE INDEX ix_topics_status ON topics (status);
CREATE INDEX ix_topics_normalized_name ON topics (normalized_name);
CREATE INDEX ix_topics_user_id ON topics (user_id);
CREATE INDEX ix_topics_mastery_classification ON topics (mastery_classification);
CREATE INDEX ix_topics_unit_id ON topics (unit_id);
CREATE INDEX ix_learning_events_event_type ON learning_events (event_type);
CREATE INDEX ix_learning_user_topic_created ON learning_events (user_id, topic_id, created_at);
CREATE INDEX ix_learning_events_topic_id ON learning_events (topic_id);
CREATE INDEX ix_learning_events_id ON learning_events (id);
CREATE INDEX ix_learning_events_user_id ON learning_events (user_id);
CREATE INDEX ix_revision_schedule_due_date ON revision_schedule (due_date);
CREATE INDEX ix_revision_schedule_id ON revision_schedule (id);
CREATE INDEX ix_revision_schedule_user_id ON revision_schedule (user_id);
CREATE INDEX ix_revision_schedule_topic_id ON revision_schedule (topic_id);
CREATE INDEX ix_topic_dependencies_prereq_topic_id ON topic_dependencies (prereq_topic_id);
CREATE INDEX ix_topic_dependencies_id ON topic_dependencies (id);
CREATE INDEX ix_topic_dependencies_subject_id ON topic_dependencies (subject_id);
CREATE INDEX ix_topic_dependencies_user_id ON topic_dependencies (user_id);
CREATE INDEX ix_topic_dependencies_postreq_topic_id ON topic_dependencies (postreq_topic_id);
COMMIT;
