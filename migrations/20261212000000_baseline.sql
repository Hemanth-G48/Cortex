-- Baseline schema snapshot of Cortex student_os.db (Phase 1).
-- Generated from live DB sqlite_master (read-only) on 2026-12-12;
-- tables/indexes/triggers reproduced with IF NOT EXISTS so applying
-- this file to the existing database is a no-op.
-- NOTE: kb_fts (FTS5 virtual table + shadow tables) is excluded;
-- its DDL lives in backend/app/services/kb/fts.py and is recreated
-- idempotently by the Python lifespan. Rust recreates it in Phase 4.

CREATE TABLE IF NOT EXISTS agent_runs (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	request TEXT NOT NULL, 
	"plan" TEXT, 
	steps TEXT, 
	result TEXT, 
	status VARCHAR(20), 
	latency_ms INTEGER, 
	cost_estimate FLOAT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	finished_at DATETIME, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS ai_insights (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	text TEXT NOT NULL, 
	stats_json TEXT NOT NULL, 
	ai_used BOOLEAN NOT NULL, 
	analyzed_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS ai_logs (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	feature VARCHAR(30) NOT NULL, 
	request TEXT, 
	retrieval TEXT, 
	response TEXT, 
	latency_ms INTEGER, 
	tokens INTEGER, 
	cost_estimate FLOAT, 
	feedback INTEGER, 
	faithfulness_score FLOAT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS assignments (
	id INTEGER NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	description VARCHAR(500), 
	course_id INTEGER, 
	due_date DATE NOT NULL, 
	status VARCHAR(50), google_id VARCHAR(100), type VARCHAR(30) DEFAULT 'Homework', type_color VARCHAR(20), time_estimate INTEGER, file_url VARCHAR(500), 
	PRIMARY KEY (id), 
	FOREIGN KEY(course_id) REFERENCES courses (id)
);

CREATE TABLE IF NOT EXISTS attendance (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	subject_id INTEGER NOT NULL, 
	class_date DATE NOT NULL, 
	present BOOLEAN, 
	note TEXT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_attendance_user_subject_date UNIQUE (user_id, subject_id, class_date), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(subject_id) REFERENCES curriculum_subjects (id)
);

CREATE TABLE IF NOT EXISTS book_concept_state (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	concept VARCHAR(200) NOT NULL, 
	my_status VARCHAR(20), 
	learned_from_book_id INTEGER, 
	page_ref INTEGER, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_book_concept_user_concept UNIQUE (user_id, concept), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS book_gap_analysis (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	book_id INTEGER NOT NULL, 
	status VARCHAR(20), 
	total_pages INTEGER, 
	chapters INTEGER, 
	total_concepts INTEGER, 
	known INTEGER, 
	partial INTEGER, 
	unknown INTEGER, 
	historical INTEGER, 
	recommended_pages INTEGER, 
	recommended_pct FLOAT, 
	errors_json TEXT, 
	analyzed_at DATETIME DEFAULT CURRENT_TIMESTAMP, needs_review INTEGER DEFAULT 0, deep_analyzed INTEGER DEFAULT 0, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_book_gap_user_book UNIQUE (user_id, book_id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(book_id) REFERENCES books (id)
);

CREATE TABLE IF NOT EXISTS book_gap_items (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	book_id INTEGER NOT NULL, 
	concept VARCHAR(200) NOT NULL, 
	display_name VARCHAR(200) NOT NULL, 
	chapter VARCHAR(200), 
	section VARCHAR(200), 
	page_start INTEGER, 
	page_end INTEGER, 
	snippet TEXT, 
	why TEXT, 
	status VARCHAR(20), 
	my_status VARCHAR(20), 
	knowledge_level INTEGER, 
	difficulty VARCHAR(20), 
	est_minutes INTEGER, 
	is_historical BOOLEAN, 
	historical_note VARCHAR(500), 
	learned_from_book_id INTEGER, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, deep_topic_id INTEGER, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_book_gap_book_concept UNIQUE (book_id, concept), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(book_id) REFERENCES books (id)
);

CREATE TABLE IF NOT EXISTS book_gap_topics (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	book_id INTEGER NOT NULL, 
	title VARCHAR(300) NOT NULL, 
	level INTEGER, 
	parent_title VARCHAR(300), 
	page_start INTEGER, 
	page_end INTEGER, 
	status VARCHAR(20), 
	match_source VARCHAR(20), 
	second_brain_match VARCHAR(200), 
	confidence FLOAT, 
	deep_status VARCHAR(20), 
	deep_result_json TEXT, 
	analyzed_at DATETIME, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_book_topic_book_title UNIQUE (book_id, title), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(book_id) REFERENCES books (id)
);

CREATE TABLE IF NOT EXISTS books (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	title VARCHAR(300) NOT NULL, 
	author VARCHAR(200), 
	category VARCHAR(20), 
	cover_url VARCHAR(500), 
	file_url VARCHAR(500), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS braindumps (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	content TEXT, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS capture_xp_grants (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	kind VARCHAR(20) NOT NULL, 
	trigger_key VARCHAR(200) NOT NULL, 
	amount INTEGER, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_capture_xp_trigger UNIQUE (user_id, kind, trigger_key), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS categorize_suggestions (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	document_id INTEGER NOT NULL, 
	proposed_path VARCHAR(1000) NOT NULL, 
	rule VARCHAR(10), 
	status VARCHAR(20), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(document_id) REFERENCES kb_documents (id)
);

CREATE TABLE IF NOT EXISTS characters (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	class_name VARCHAR(50), 
	level INTEGER, 
	xp INTEGER, 
	strength INTEGER, 
	agility INTEGER, 
	intelligence INTEGER, 
	endurance INTEGER, 
	current_quests INTEGER, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS course_gap_analysis (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	course_id INTEGER NOT NULL, 
	payload_json TEXT NOT NULL, 
	analyzed_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_course_gap_analysis_user_course UNIQUE (user_id, course_id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(course_id) REFERENCES courses (id)
);

CREATE TABLE IF NOT EXISTS course_sync_log (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	created INTEGER, 
	updated INTEGER, 
	removed INTEGER, 
	courses INTEGER, 
	sources INTEGER, 
	documents INTEGER, 
	course_tags INTEGER, 
	errors_json TEXT, 
	synced_at DATETIME DEFAULT CURRENT_TIMESTAMP, course_folders INTEGER DEFAULT 0, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS course_weights (
	id INTEGER NOT NULL, 
	course_id INTEGER NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	weight FLOAT, 
	PRIMARY KEY (id), 
	FOREIGN KEY(course_id) REFERENCES courses (id)
);

CREATE TABLE IF NOT EXISTS courses (
	id INTEGER NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	image_url VARCHAR(500), 
	current_assignment INTEGER, 
	total_assignments INTEGER, 
	next_exam INTEGER, 
	total_exams INTEGER, 
	status VARCHAR(50), 
	user_id INTEGER, credits INTEGER DEFAULT 3, google_id VARCHAR(100), curriculum_subject_id INTEGER, source_type VARCHAR(20) DEFAULT 'manual', kb_tag_id INTEGER, classroom_url VARCHAR(1000), kb_document_count INTEGER DEFAULT 0, kb_source_id INTEGER, kb_folder_path VARCHAR(500), description TEXT, color VARCHAR(50), 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS curriculum_courses (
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

CREATE TABLE IF NOT EXISTS curriculum_subjects (
	id INTEGER NOT NULL, 
	program_id INTEGER NOT NULL, 
	name VARCHAR(200) NOT NULL, 
	code VARCHAR(50) NOT NULL, 
	semester INTEGER, 
	credits INTEGER, 
	description TEXT, 
	is_active BOOLEAN, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, semester_label VARCHAR(50), 
	PRIMARY KEY (id), 
	CONSTRAINT uq_curriculum_subject_program_code UNIQUE (program_id, code), 
	FOREIGN KEY(program_id) REFERENCES curriculum_courses (id)
);

CREATE TABLE IF NOT EXISTS curriculum_units (
	id INTEGER NOT NULL, 
	subject_id INTEGER NOT NULL, 
	unit_number INTEGER NOT NULL, 
	name VARCHAR(200) NOT NULL, 
	description TEXT, 
	is_active BOOLEAN, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, semester VARCHAR(30), 
	PRIMARY KEY (id), 
	CONSTRAINT uq_curriculum_unit_subject_number UNIQUE (subject_id, unit_number), 
	FOREIGN KEY(subject_id) REFERENCES curriculum_subjects (id)
);

CREATE TABLE IF NOT EXISTS daily_logs (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	date DATE NOT NULL, 
	time_focused INTEGER, 
	status VARCHAR(50), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS daily_schedule_items (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	date DATE NOT NULL, 
	time_range VARCHAR(30) NOT NULL, 
	activity VARCHAR(200) NOT NULL, 
	category VARCHAR(30), 
	cat_class VARCHAR(50), 
	location VARCHAR(200), 
	energy VARCHAR(10), 
	e_class VARCHAR(50), 
	notes TEXT, 
	done BOOLEAN, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS diet_plans (
	id INTEGER NOT NULL, 
	title VARCHAR(100) NOT NULL, 
	is_active BOOLEAN, 
	sort_order INTEGER, 
	user_id INTEGER, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS document_tags (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	document_id INTEGER NOT NULL, 
	tag_id INTEGER NOT NULL, 
	provenance VARCHAR(10), 
	PRIMARY KEY (id), 
	CONSTRAINT uq_document_tags_doc_tag UNIQUE (document_id, tag_id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(document_id) REFERENCES kb_documents (id), 
	FOREIGN KEY(tag_id) REFERENCES kb_tags (id)
);

CREATE TABLE IF NOT EXISTS episodic_memory (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	event_type VARCHAR(30) NOT NULL, 
	summary TEXT NOT NULL, 
	refs TEXT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS events (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	time TIME, 
	date DATE NOT NULL, 
	location VARCHAR(200), 
	is_completed BOOLEAN, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, google_id VARCHAR(100), 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS exams (
	id INTEGER NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	course_id INTEGER, 
	date DATE NOT NULL, 
	status VARCHAR(50), 
	PRIMARY KEY (id), 
	FOREIGN KEY(course_id) REFERENCES courses (id)
);

CREATE TABLE IF NOT EXISTS exercises (
	id INTEGER NOT NULL, 
	name VARCHAR(200) NOT NULL, 
	muscle_group_id INTEGER, 
	sets INTEGER, 
	reps INTEGER, 
	weight FLOAT, 
	user_id INTEGER, 
	PRIMARY KEY (id), 
	FOREIGN KEY(muscle_group_id) REFERENCES muscle_groups (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS expenses (
	id INTEGER NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	cost FLOAT, 
	date DATE NOT NULL, 
	category VARCHAR(50), 
	user_id INTEGER, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS fitness_goals (
	id INTEGER NOT NULL, 
	user_id INTEGER, 
	name VARCHAR(200) NOT NULL, 
	target FLOAT NOT NULL, 
	current FLOAT, 
	unit VARCHAR(50), 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS flashcard_decks (
	id INTEGER NOT NULL, 
	name VARCHAR(200) NOT NULL, 
	course_id INTEGER, 
	created_at DATETIME, 
	PRIMARY KEY (id), 
	FOREIGN KEY(course_id) REFERENCES courses (id)
);

CREATE TABLE IF NOT EXISTS flashcards (
	id INTEGER NOT NULL, 
	deck_id INTEGER NOT NULL, 
	front TEXT NOT NULL, 
	back TEXT NOT NULL, 
	difficulty VARCHAR(20), 
	streak INTEGER, 
	next_review DATETIME, 
	created_at DATETIME, state INTEGER, step INTEGER, stability FLOAT, reps INTEGER DEFAULT 0, lapses INTEGER DEFAULT 0, fsrs_difficulty FLOAT, 
	PRIMARY KEY (id), 
	FOREIGN KEY(deck_id) REFERENCES flashcard_decks (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS folder_gap_analysis (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	folder_id INTEGER NOT NULL, 
	payload_json TEXT NOT NULL, 
	analyzed_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_folder_gap_analysis_user_folder UNIQUE (user_id, folder_id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(folder_id) REFERENCES kb_folders (id)
);

CREATE TABLE IF NOT EXISTS gap_analysis_history (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	scope_type VARCHAR(10) NOT NULL, 
	course_id INTEGER, 
	goal_key VARCHAR(60), 
	snapshot_json TEXT NOT NULL, 
	analyzed_at DATETIME NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS goal_gap_analysis (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	goal_key VARCHAR(60) NOT NULL, 
	payload_json TEXT NOT NULL, 
	analyzed_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_goal_gap_analysis_user_goal UNIQUE (user_id, goal_key), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS goals (
	id INTEGER NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	quarter VARCHAR(10) NOT NULL, 
	progress_percentage FLOAT, 
	year INTEGER NOT NULL, habit_id INTEGER, target_date DATE, is_completed BOOLEAN DEFAULT 0, user_id INTEGER, subject_id INTEGER, roadmap_id INTEGER, 
	PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS google_tokens (
	id INTEGER NOT NULL, 
	access_token VARCHAR(500) NOT NULL, 
	refresh_token VARCHAR(500), 
	token_type VARCHAR(50), 
	expires_in INTEGER, 
	acquired_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	scope VARCHAR(1000), 
	email VARCHAR(200), 
	PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS grades (
	id INTEGER NOT NULL, 
	course_id INTEGER NOT NULL, 
	assignment_id INTEGER, 
	title VARCHAR(200) NOT NULL, 
	points_earned FLOAT, 
	points_possible FLOAT, 
	category_id INTEGER, 
	date DATE, 
	PRIMARY KEY (id), 
	FOREIGN KEY(course_id) REFERENCES courses (id), 
	FOREIGN KEY(category_id) REFERENCES course_weights (id)
);

CREATE TABLE IF NOT EXISTS habit_logs (
	id INTEGER NOT NULL, 
	habit_id INTEGER, 
	date DATE NOT NULL, 
	completed BOOLEAN, 
	count INTEGER, type VARCHAR(10) DEFAULT 'good', status VARCHAR(20) DEFAULT 'Completed', xp_change INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0, 
	PRIMARY KEY (id), 
	FOREIGN KEY(habit_id) REFERENCES habits (id)
);

CREATE TABLE IF NOT EXISTS habits (
	id INTEGER NOT NULL, 
	name VARCHAR(200) NOT NULL, 
	description TEXT, 
	frequency VARCHAR(20), 
	target_count INTEGER, 
	current_streak INTEGER, 
	longest_streak INTEGER, 
	user_id INTEGER, color_theme VARCHAR(20) DEFAULT 'blue', is_archived BOOLEAN DEFAULT 0, habit_type VARCHAR(20) DEFAULT 'good', xp_reward INTEGER DEFAULT 30, xp_penalty INTEGER DEFAULT 20, image_url VARCHAR(500), days_caught INTEGER DEFAULT 0, goal VARCHAR(300), heatmap_data TEXT, archived_reason VARCHAR(300), archived_document_id INTEGER, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS institutions (
	id INTEGER NOT NULL, 
	name VARCHAR(200) NOT NULL, 
	short_name VARCHAR(50) NOT NULL, 
	description TEXT, 
	is_active BOOLEAN, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	UNIQUE (short_name)
);

CREATE TABLE IF NOT EXISTS interview_sessions (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	skill VARCHAR(200) NOT NULL, 
	level VARCHAR(20), 
	questions TEXT, 
	answers TEXT, 
	total_score INTEGER, 
	status VARCHAR(20), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS journal_entries (
	id INTEGER NOT NULL, 
	user_id INTEGER, 
	date DATE NOT NULL, 
	content TEXT NOT NULL, 
	mood VARCHAR(50), 
	tags VARCHAR(500), 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS kb_chunks (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	document_id INTEGER NOT NULL, 
	seq INTEGER, 
	content TEXT NOT NULL, 
	char_start INTEGER, 
	char_end INTEGER, 
	heading_path VARCHAR(500), 
	token_estimate INTEGER, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(document_id) REFERENCES kb_documents (id)
);

CREATE TABLE IF NOT EXISTS kb_citations (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	document_id INTEGER, 
	cite_key VARCHAR(200) NOT NULL, 
	title TEXT, 
	authors TEXT, 
	year INTEGER, 
	venue VARCHAR(300), 
	doi VARCHAR(300), 
	arxiv_id VARCHAR(100), 
	raw_text TEXT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_kb_citations_user_key UNIQUE (user_id, cite_key), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(document_id) REFERENCES kb_documents (id)
);

CREATE TABLE IF NOT EXISTS kb_concepts (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	canonical_name VARCHAR(300) NOT NULL, 
	definition TEXT, 
	aliases TEXT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_kb_concepts_user_name UNIQUE (user_id, canonical_name), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS kb_context_overrides (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	data_json TEXT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS kb_documents (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	source_id INTEGER, 
	path_rel VARCHAR(1000), 
	title VARCHAR(500), 
	doc_type VARCHAR(20), 
	content_hash VARCHAR(64), 
	char_count INTEGER, 
	frontmatter_json TEXT, 
	outline_json TEXT, 
	metadata_json TEXT, 
	extracted_text TEXT, 
	ocr_used BOOLEAN, 
	needs_ocr BOOLEAN, 
	status VARCHAR(20), 
	doc_date DATE, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME, 
	indexed_at DATETIME, file_path VARCHAR(1000), author VARCHAR(300), source_url VARCHAR(1000), language VARCHAR(20), reading_time_seconds INTEGER, embedding_dirty BOOLEAN DEFAULT 1, graph_dirty BOOLEAN DEFAULT 1, tags_dirty BOOLEAN DEFAULT 1, quality_score INTEGER, quality_detail TEXT, summary_dirty BOOLEAN DEFAULT 0, file_mtime_ns BIGINT, file_size BIGINT, last_error TEXT, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(source_id) REFERENCES kb_sources (id)
);

CREATE TABLE IF NOT EXISTS "kb_edges" ("id" INTEGER PRIMARY KEY, "user_id" INTEGER NOT NULL REFERENCES users (id), "source_document_id" INTEGER NOT NULL REFERENCES kb_documents (id), "target_document_id" INTEGER REFERENCES kb_documents (id), "relation" VARCHAR(30), "weight" FLOAT, "provenance" VARCHAR(10) DEFAULT 'auto', "target_type" VARCHAR(20) DEFAULT 'document', "target_concept_id" INTEGER, "status" VARCHAR(20) DEFAULT 'active');

CREATE TABLE IF NOT EXISTS kb_embeddings (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	chunk_id INTEGER NOT NULL, 
	model VARCHAR(100), 
	dim INTEGER, 
	content_hash VARCHAR(64), 
	vector TEXT NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(chunk_id) REFERENCES kb_chunks (id)
);

CREATE TABLE IF NOT EXISTS kb_eval_runs (
	id INTEGER NOT NULL, 
	user_id INTEGER, 
	golden_set VARCHAR(120) NOT NULL, 
	mode VARCHAR(20), 
	queries INTEGER, 
	recall_at_k FLOAT, 
	precision_at_k FLOAT, 
	mrr FLOAT, 
	faithfulness FLOAT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS kb_flashcard_candidates (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	document_id INTEGER NOT NULL, 
	source_chunk_id INTEGER, 
	question TEXT NOT NULL, 
	answer TEXT NOT NULL, 
	status VARCHAR(20), 
	deck_id INTEGER, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, source VARCHAR(10) DEFAULT 'manual', 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(document_id) REFERENCES kb_documents (id)
);

CREATE TABLE IF NOT EXISTS kb_folders (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	source_id INTEGER, 
	course_id INTEGER, 
	parent_id INTEGER, 
	path VARCHAR(1000) NOT NULL, 
	name VARCHAR(300) NOT NULL, 
	depth INTEGER, 
	doc_count INTEGER, 
	description TEXT, 
	status VARCHAR(50), 
	color VARCHAR(50), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_kb_folders_user_source_path UNIQUE (user_id, source_id, path), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(source_id) REFERENCES kb_sources (id), 
	FOREIGN KEY(course_id) REFERENCES courses (id), 
	FOREIGN KEY(parent_id) REFERENCES kb_folders (id)
);

CREATE TABLE IF NOT EXISTS kb_generation_logs (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	kind VARCHAR(30) NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS kb_jobs (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	job_type VARCHAR(20), 
	status VARCHAR(20), 
	total_items INTEGER, 
	processed_items INTEGER, 
	error TEXT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	finished_at DATETIME, ref_type VARCHAR(20), ref_id INTEGER, ref_ids_json TEXT, summary_json TEXT, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS kb_quality_suggestions (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	document_id INTEGER NOT NULL, 
	action VARCHAR(100) NOT NULL, 
	detail TEXT, 
	status VARCHAR(20), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(document_id) REFERENCES kb_documents (id)
);

CREATE TABLE IF NOT EXISTS kb_quiz_links (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	quiz_id INTEGER NOT NULL, 
	document_id INTEGER NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_kb_quiz_links_user_quiz UNIQUE (user_id, quiz_id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(quiz_id) REFERENCES quizzes (id), 
	FOREIGN KEY(document_id) REFERENCES kb_documents (id)
);

CREATE TABLE IF NOT EXISTS kb_search_events (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	"query" VARCHAR(500) NOT NULL, 
	mode VARCHAR(20), 
	result_ids TEXT, 
	clicked_id INTEGER, 
	rating INTEGER, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS kb_sources (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	name VARCHAR(200) NOT NULL, 
	source_type VARCHAR(30), 
	root_path VARCHAR(500), 
	enabled BOOLEAN, 
	last_scanned_at DATETIME, 
	files_seen INTEGER, 
	files_added INTEGER, 
	files_changed INTEGER, 
	files_removed INTEGER, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, duplicate_map_json TEXT, sync_type VARCHAR(20) DEFAULT 'none', sync_cursor_json TEXT, sync_source_path VARCHAR(500), 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS kb_summaries (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	document_id INTEGER NOT NULL, 
	content TEXT NOT NULL, 
	key_points TEXT, 
	definitions TEXT, 
	open_questions TEXT, 
	model VARCHAR(120), 
	content_hash VARCHAR(64), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_kb_summaries_user_doc UNIQUE (user_id, document_id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(document_id) REFERENCES kb_documents (id)
);

CREATE TABLE IF NOT EXISTS kb_tags (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	kind VARCHAR(10), 
	PRIMARY KEY (id), 
	CONSTRAINT uq_kb_tags_user_name UNIQUE (user_id, name), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS kb_versions (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	document_id INTEGER NOT NULL, 
	version_seq INTEGER, 
	content_hash VARCHAR(64), 
	snapshot_text TEXT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_kb_versions_doc_seq UNIQUE (document_id, version_seq), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(document_id) REFERENCES kb_documents (id)
);

CREATE TABLE IF NOT EXISTS labs (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	subject_id INTEGER NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	lab_date DATE, 
	status VARCHAR(20), 
	pre_requisite_topic_ids TEXT, 
	notes TEXT, 
	submission_url VARCHAR(500), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(subject_id) REFERENCES curriculum_subjects (id)
);

CREATE TABLE IF NOT EXISTS learning_dependencies (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	plan_id INTEGER NOT NULL, 
	from_label VARCHAR(300) NOT NULL, 
	to_label VARCHAR(300) NOT NULL, 
	from_url VARCHAR(600), 
	to_url VARCHAR(600), 
	source VARCHAR(20), 
	note VARCHAR(300), 
	sort_order INTEGER, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(plan_id) REFERENCES learning_plans (id)
);

CREATE TABLE IF NOT EXISTS learning_events (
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

CREATE TABLE IF NOT EXISTS learning_path_resources (
	id INTEGER NOT NULL, 
	path_id INTEGER NOT NULL, 
	resource_id INTEGER NOT NULL, 
	section VARCHAR(200), 
	sort_order INTEGER, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_path_resource UNIQUE (path_id, resource_id), 
	FOREIGN KEY(path_id) REFERENCES learning_paths (id), 
	FOREIGN KEY(resource_id) REFERENCES learning_resources (id)
);

CREATE TABLE IF NOT EXISTS learning_paths (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	plan_id INTEGER NOT NULL, 
	platform VARCHAR(120) NOT NULL, 
	title VARCHAR(300) NOT NULL, 
	description TEXT, 
	difficulty VARCHAR(60), 
	source_url VARCHAR(600) NOT NULL, 
	first_resource_url VARCHAR(600), 
	resource_total INTEGER, 
	section_count INTEGER, 
	resource_count INTEGER, 
	crawl_status VARCHAR(24), 
	final_url VARCHAR(600), 
	status_code INTEGER, 
	error VARCHAR(300), 
	crawled_at DATETIME, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(plan_id) REFERENCES learning_plans (id)
);

CREATE TABLE IF NOT EXISTS learning_plans (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	goal VARCHAR(300) NOT NULL, 
	goal_key VARCHAR(60), 
	description TEXT, 
	resources_json TEXT, 
	knowledge_json TEXT, 
	plan_json TEXT, 
	status VARCHAR(20), 
	engine VARCHAR(20), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	generated_at DATETIME, source_json TEXT, schedule_json TEXT, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS learning_resources (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	plan_id INTEGER NOT NULL, 
	title VARCHAR(300) NOT NULL, 
	url VARCHAR(600), 
	resource_type VARCHAR(20), 
	difficulty VARCHAR(60), 
	section VARCHAR(200), 
	sort_order INTEGER, 
	url_key VARCHAR(600), 
	crawl_status VARCHAR(24), 
	requested_url VARCHAR(600), 
	final_url VARCHAR(600), 
	status_code INTEGER, 
	error VARCHAR(300), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(plan_id) REFERENCES learning_plans (id)
);

CREATE TABLE IF NOT EXISTS learning_tasks (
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
	done BOOLEAN, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, resource_id INTEGER, path_id INTEGER, 
	PRIMARY KEY (id), 
	FOREIGN KEY(plan_id) REFERENCES learning_plans (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS life_areas (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	satisfaction_score INTEGER, 
	goal TEXT, 
	description TEXT, 
	image_url VARCHAR(500), 
	progress_percent FLOAT, 
	sort_order INTEGER, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, target_days INTEGER, status VARCHAR(50) DEFAULT 'In progress', total_xp_earned INTEGER DEFAULT 0, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS materials (
	id INTEGER NOT NULL, 
	unit_id INTEGER NOT NULL, 
	uploaded_by_id INTEGER, 
	title VARCHAR(300), 
	description TEXT, 
	file_type VARCHAR(20), 
	file_url VARCHAR(500), 
	file_size INTEGER, 
	original_file_name VARCHAR(260), 
	view_count INTEGER, 
	download_count INTEGER, 
	is_active BOOLEAN, 
	extracted_text TEXT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(unit_id) REFERENCES curriculum_units (id), 
	FOREIGN KEY(uploaded_by_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS micro_sessions (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	topic_id INTEGER, 
	chunk_id INTEGER, 
	practice_task TEXT, 
	duration_mins INTEGER, 
	status VARCHAR(20), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	completed_at DATETIME, learning_plan_id INTEGER, learning_task_id INTEGER, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(topic_id) REFERENCES topics (id), 
	FOREIGN KEY(chunk_id) REFERENCES kb_chunks (id)
);

CREATE TABLE IF NOT EXISTS missing_note_suggestions (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	concept_id INTEGER, 
	topic_id INTEGER, 
	reason TEXT, 
	outline_template TEXT, 
	linked_material_ids TEXT, 
	status VARCHAR(20), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(concept_id) REFERENCES kb_concepts (id), 
	FOREIGN KEY(topic_id) REFERENCES topics (id)
);

CREATE TABLE IF NOT EXISTS mission_tasks (
	id INTEGER NOT NULL, 
	mission_id INTEGER NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	completed BOOLEAN, 
	sort_order INTEGER, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(mission_id) REFERENCES missions (id)
);

CREATE TABLE IF NOT EXISTS missions (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	description TEXT, 
	mission_type VARCHAR(50), 
	priority VARCHAR(20), 
	status VARCHAR(50), 
	due_date DATE, 
	xp_reward INTEGER, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, linked_quests VARCHAR(500), 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS mistake_analyses (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	question_id INTEGER NOT NULL, 
	student_answer TEXT, 
	walkthrough TEXT, 
	missed_points TEXT, 
	recommended_chunk_id INTEGER, 
	recommended_concept_id INTEGER, 
	revision_task_created INTEGER, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(question_id) REFERENCES practice_questions (id)
);

CREATE TABLE IF NOT EXISTS mock_test_attempts (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	mock_test_id INTEGER NOT NULL, 
	started_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	finished_at DATETIME, 
	answers TEXT, 
	score INTEGER, 
	total INTEGER, 
	per_topic TEXT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(mock_test_id) REFERENCES mock_tests (id)
);

CREATE TABLE IF NOT EXISTS mock_tests (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	subject_id INTEGER NOT NULL, 
	title VARCHAR(300) NOT NULL, 
	structure_json TEXT, 
	duration_mins INTEGER, 
	status VARCHAR(10), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(subject_id) REFERENCES curriculum_subjects (id)
);

CREATE TABLE IF NOT EXISTS mood_logs (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	mood VARCHAR(20) NOT NULL, 
	energy INTEGER NOT NULL, 
	note TEXT, 
	logged_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS muscle_groups (
	id INTEGER NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	body_part VARCHAR(20), 
	image_3d_url VARCHAR(500), 
	sort_order INTEGER, 
	user_id INTEGER, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS notes (
	id INTEGER NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	content TEXT, 
	course_id INTEGER, 
	created_date DATE NOT NULL, pinned BOOLEAN DEFAULT 0, updated_at DATETIME, 
	PRIMARY KEY (id), 
	FOREIGN KEY(course_id) REFERENCES courses (id)
);

CREATE TABLE IF NOT EXISTS notifications (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	kind VARCHAR(30), 
	title VARCHAR(200) NOT NULL, 
	body TEXT, 
	ref_type VARCHAR(30), 
	ref_id INTEGER, 
	read BOOLEAN, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS outdated_notes (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	document_id INTEGER NOT NULL, 
	reason VARCHAR(30) NOT NULL, 
	evidence_json TEXT, 
	status VARCHAR(20), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(document_id) REFERENCES kb_documents (id)
);

CREATE TABLE IF NOT EXISTS personal_records (
	id INTEGER NOT NULL, 
	exercise_name VARCHAR(200) NOT NULL, 
	current_weight FLOAT, 
	target_weight FLOAT, 
	unit VARCHAR(20), 
	user_id INTEGER, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS pomodoro_sessions (
	id INTEGER NOT NULL, 
	user_id INTEGER, 
	start_time DATETIME NOT NULL, 
	duration_minutes INTEGER NOT NULL, 
	completed BOOLEAN, 
	task_description VARCHAR(500), mode VARCHAR(10) DEFAULT 'Focus', 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS portswigger_sessions (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	email VARCHAR(255) NOT NULL, 
	password_obfuscated TEXT, 
	cookies_json TEXT, 
	expires_at DATETIME, 
	last_login_at DATETIME, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS practice_adaptive_state (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	topic_id INTEGER NOT NULL, 
	tier VARCHAR(1) NOT NULL, 
	attempts_json TEXT, 
	streak INTEGER, 
	last_result TEXT, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_adaptive_user_topic UNIQUE (user_id, topic_id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(topic_id) REFERENCES topics (id)
);

CREATE TABLE IF NOT EXISTS practice_questions (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	topic_id INTEGER NOT NULL, 
	question TEXT NOT NULL, 
	options TEXT, 
	answer TEXT, 
	explanation TEXT, 
	bloom_level VARCHAR(30), 
	difficulty VARCHAR(1), 
	source_chunk_ids TEXT, 
	status VARCHAR(10), 
	question_hash VARCHAR(64) NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_practice_user_hash UNIQUE (user_id, question_hash), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(topic_id) REFERENCES topics (id)
);

CREATE TABLE IF NOT EXISTS project_tasks (
	id INTEGER NOT NULL, 
	project_id INTEGER, 
	title VARCHAR(200) NOT NULL, 
	completed BOOLEAN, 
	PRIMARY KEY (id), 
	FOREIGN KEY(project_id) REFERENCES projects (id)
);

CREATE TABLE IF NOT EXISTS projects (
	id INTEGER NOT NULL, 
	user_id INTEGER, 
	name VARCHAR(200) NOT NULL, 
	description TEXT, 
	status VARCHAR(50), 
	deadline DATE, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS prompt_versions (
	id INTEGER NOT NULL, 
	feature VARCHAR(30) NOT NULL, 
	version INTEGER, 
	template TEXT NOT NULL, 
	is_active INTEGER, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_prompt_versions_feature_version UNIQUE (feature, version)
);

CREATE TABLE IF NOT EXISTS quest_tasks (
	id INTEGER NOT NULL, 
	quest_id INTEGER, 
	title VARCHAR(200) NOT NULL, 
	completed BOOLEAN, 
	PRIMARY KEY (id), 
	FOREIGN KEY(quest_id) REFERENCES quests (id)
);

CREATE TABLE IF NOT EXISTS quests (
	id INTEGER NOT NULL, 
	user_id INTEGER, 
	title VARCHAR(200) NOT NULL, 
	description TEXT, 
	xp_reward INTEGER, 
	status VARCHAR(50), 
	due_date DATE, 
	category VARCHAR(100), 
	priority VARCHAR(20), 
	time_estimate INTEGER, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS quiz_attempts (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	quiz_id INTEGER NOT NULL, 
	answers JSON NOT NULL, 
	score INTEGER, 
	total_questions INTEGER, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(quiz_id) REFERENCES quizzes (id)
);

CREATE TABLE IF NOT EXISTS "quizzes" ("id" INTEGER PRIMARY KEY, "unit_id" INTEGER REFERENCES curriculum_units(id), "questions" JSON, "difficulty" VARCHAR(20), "created_at" DATETIME);

CREATE TABLE IF NOT EXISTS reflections (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	week_start DATE NOT NULL, 
	content TEXT NOT NULL, 
	insights TEXT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_reflections_user_week UNIQUE (user_id, week_start), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS reminders (
	id INTEGER NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	time TIME, 
	date DATE NOT NULL, 
	is_completed BOOLEAN, 
	PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS revision_schedule (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	topic_id INTEGER NOT NULL, 
	interval_days INTEGER, 
	ease FLOAT, 
	repetitions INTEGER, 
	due_date DATETIME NOT NULL, 
	last_reviewed_at DATETIME, stability FLOAT, difficulty FLOAT, state INTEGER, step INTEGER, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_revision_user_topic UNIQUE (user_id, topic_id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(topic_id) REFERENCES topics (id)
);

CREATE TABLE IF NOT EXISTS rewards (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	description TEXT, 
	xp_cost INTEGER NOT NULL, 
	image_url VARCHAR(500), 
	category VARCHAR(100), 
	is_available BOOLEAN, 
	claimed_date DATETIME, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS roadmaps (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	subject_id INTEGER NOT NULL, 
	version INTEGER, 
	status VARCHAR(20), 
	plan_json TEXT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(subject_id) REFERENCES curriculum_subjects (id)
);

CREATE TABLE IF NOT EXISTS schedule_events (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	day_of_week INTEGER NOT NULL, 
	start_time TIME, 
	end_time TIME, 
	reference_type VARCHAR(50), 
	reference_id INTEGER, 
	color VARCHAR(20), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, event_type VARCHAR(50), location VARCHAR(200), 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS schedules (
	id INTEGER NOT NULL, 
	day VARCHAR(10) NOT NULL, 
	time_slot VARCHAR(50) NOT NULL, 
	subject_name VARCHAR(100) NOT NULL, 
	color VARCHAR(20), 
	PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS sleep_logs (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	date DATE NOT NULL, 
	bedtime VARCHAR(5) NOT NULL, 
	wake_time VARCHAR(5) NOT NULL, 
	quality INTEGER NOT NULL, 
	notes TEXT, 
	PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS study_plans (
	id INTEGER NOT NULL, 
	subject VARCHAR(200) NOT NULL, 
	exam_date VARCHAR(20), 
	weeks_json TEXT NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, user_id INTEGER, 
	PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS subject_profiles (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	curriculum_subject_id INTEGER, 
	raw_syllabus_text TEXT, 
	parsed_json TEXT, 
	semester VARCHAR(30), 
	status VARCHAR(20), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(curriculum_subject_id) REFERENCES curriculum_subjects (id)
);

CREATE TABLE IF NOT EXISTS summaries (
	id INTEGER NOT NULL, 
	"key" VARCHAR(255), 
	unit_ids JSON NOT NULL, 
	content TEXT NOT NULL, 
	key_points JSON NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_summary_key UNIQUE ("key")
);

CREATE TABLE IF NOT EXISTS tasks (
	id INTEGER NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	subject_tag VARCHAR(50), 
	priority_tag VARCHAR(10), 
	due_date DATE, 
	status VARCHAR(50), 
	user_id INTEGER, project_id INTEGER, priority_quadrant VARCHAR(30), 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS topic_dependencies (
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

CREATE TABLE IF NOT EXISTS topics (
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
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, mastery_score FLOAT DEFAULT 0.0, mastery_classification VARCHAR(10) DEFAULT 'unknown', 
	PRIMARY KEY (id), 
	CONSTRAINT uq_topic_user_subject_name UNIQUE (user_id, subject_id, normalized_name), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(subject_id) REFERENCES curriculum_subjects (id), 
	FOREIGN KEY(unit_id) REFERENCES curriculum_units (id)
);

CREATE TABLE IF NOT EXISTS tutor_messages (
	id INTEGER NOT NULL, 
	session_id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	role VARCHAR(10) NOT NULL, 
	content TEXT NOT NULL, 
	sources TEXT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(session_id) REFERENCES tutor_sessions (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS tutor_sessions (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS user_memory (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	concept_id INTEGER NOT NULL, 
	strength FLOAT, 
	exposure_count INTEGER, 
	last_seen DATETIME, 
	source VARCHAR(20), 
	updated_at DATETIME, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_user_memory_user_concept UNIQUE (user_id, concept_id), 
	FOREIGN KEY(user_id) REFERENCES users (id), 
	FOREIGN KEY(concept_id) REFERENCES kb_concepts (id)
);

CREATE TABLE IF NOT EXISTS user_preferences (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	depth VARCHAR(20), 
	examples_vs_theory FLOAT, 
	style VARCHAR(20), 
	session_length_mins INTEGER, 
	explanation_style VARCHAR(20), 
	onboarding_completed BOOLEAN, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME, pomodoro_break_mins INTEGER DEFAULT 5, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS user_skills (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	skill_id VARCHAR(120) NOT NULL, 
	level INTEGER, 
	mastery FLOAT, 
	contributing_topics TEXT, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_user_skill UNIQUE (user_id, skill_id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS users (
	id INTEGER NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	avatar VARCHAR(255), 
	current_level INTEGER, 
	total_xp INTEGER, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, avatar_class VARCHAR(50) DEFAULT 'Wizard', current_streak INTEGER DEFAULT 0, current_weight FLOAT, initial_weight FLOAT, target_weight FLOAT, membership_status VARCHAR(50) DEFAULT 'Active', next_payment_date DATE, username VARCHAR(100), email VARCHAR(255), password_hash VARCHAR(255), role VARCHAR(20) DEFAULT 'student', is_admin BOOLEAN DEFAULT 0, institution_id INTEGER, program_id INTEGER, pacing_multiplier FLOAT DEFAULT 1.0, prefs_json TEXT, 
	PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS workout_splits (
	id INTEGER NOT NULL, 
	day_of_week INTEGER, 
	split_name VARCHAR(20), 
	exercise_list TEXT, 
	week_number INTEGER, 
	user_id INTEGER, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS workouts (
	id INTEGER NOT NULL, 
	user_id INTEGER, 
	date DATE NOT NULL, 
	type VARCHAR(100) NOT NULL, 
	duration_minutes INTEGER NOT NULL, 
	calories INTEGER, 
	notes TEXT, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE INDEX IF NOT EXISTS ix_agent_runs_id ON agent_runs (id);

CREATE INDEX IF NOT EXISTS ix_agent_runs_status ON agent_runs (status);

CREATE INDEX IF NOT EXISTS ix_agent_runs_user_id ON agent_runs (user_id);

CREATE INDEX IF NOT EXISTS ix_ai_insights_id ON ai_insights (id);

CREATE INDEX IF NOT EXISTS ix_ai_insights_user_id ON ai_insights (user_id);

CREATE INDEX IF NOT EXISTS ix_ai_logs_feature ON ai_logs (feature);

CREATE INDEX IF NOT EXISTS ix_ai_logs_id ON ai_logs (id);

CREATE INDEX IF NOT EXISTS ix_ai_logs_user_created ON ai_logs (user_id, created_at);

CREATE INDEX IF NOT EXISTS ix_ai_logs_user_feature ON ai_logs (user_id, feature);

CREATE INDEX IF NOT EXISTS ix_ai_logs_user_id ON ai_logs (user_id);

CREATE INDEX IF NOT EXISTS ix_assignments_id ON assignments (id);

CREATE INDEX IF NOT EXISTS ix_attendance_class_date ON attendance (class_date);

CREATE INDEX IF NOT EXISTS ix_attendance_id ON attendance (id);

CREATE INDEX IF NOT EXISTS ix_attendance_subject_id ON attendance (subject_id);

CREATE INDEX IF NOT EXISTS ix_attendance_user_id ON attendance (user_id);

CREATE INDEX IF NOT EXISTS ix_book_concept_state_id ON book_concept_state (id);

CREATE INDEX IF NOT EXISTS ix_book_concept_state_user_id ON book_concept_state (user_id);

CREATE INDEX IF NOT EXISTS ix_book_gap_analysis_book_id ON book_gap_analysis (book_id);

CREATE INDEX IF NOT EXISTS ix_book_gap_analysis_id ON book_gap_analysis (id);

CREATE INDEX IF NOT EXISTS ix_book_gap_analysis_user_id ON book_gap_analysis (user_id);

CREATE INDEX IF NOT EXISTS ix_book_gap_items_book_id ON book_gap_items (book_id);

CREATE INDEX IF NOT EXISTS ix_book_gap_items_id ON book_gap_items (id);

CREATE INDEX IF NOT EXISTS ix_book_gap_items_user_id ON book_gap_items (user_id);

CREATE INDEX IF NOT EXISTS ix_book_gap_topics_book_id ON book_gap_topics (book_id);

CREATE INDEX IF NOT EXISTS ix_book_gap_topics_id ON book_gap_topics (id);

CREATE INDEX IF NOT EXISTS ix_book_gap_topics_user_id ON book_gap_topics (user_id);

CREATE INDEX IF NOT EXISTS ix_books_id ON books (id);

CREATE INDEX IF NOT EXISTS ix_books_user_id ON books (user_id);

CREATE INDEX IF NOT EXISTS ix_braindumps_id ON braindumps (id);

CREATE UNIQUE INDEX IF NOT EXISTS ix_braindumps_user_id ON braindumps (user_id);

CREATE INDEX IF NOT EXISTS ix_capture_xp_grants_id ON capture_xp_grants (id);

CREATE INDEX IF NOT EXISTS ix_capture_xp_grants_kind ON capture_xp_grants (kind);

CREATE INDEX IF NOT EXISTS ix_capture_xp_grants_user_id ON capture_xp_grants (user_id);

CREATE INDEX IF NOT EXISTS ix_categorize_suggestions_document_id ON categorize_suggestions (document_id);

CREATE INDEX IF NOT EXISTS ix_categorize_suggestions_id ON categorize_suggestions (id);

CREATE INDEX IF NOT EXISTS ix_categorize_suggestions_status ON categorize_suggestions (status);

CREATE INDEX IF NOT EXISTS ix_categorize_suggestions_user_id ON categorize_suggestions (user_id);

CREATE INDEX IF NOT EXISTS ix_categorize_user_status ON categorize_suggestions (user_id, status);

CREATE INDEX IF NOT EXISTS ix_characters_id ON characters (id);

CREATE INDEX IF NOT EXISTS ix_course_gap_analysis_course_id ON course_gap_analysis (course_id);

CREATE INDEX IF NOT EXISTS ix_course_gap_analysis_id ON course_gap_analysis (id);

CREATE INDEX IF NOT EXISTS ix_course_gap_analysis_user_id ON course_gap_analysis (user_id);

CREATE INDEX IF NOT EXISTS ix_course_sync_log_id ON course_sync_log (id);

CREATE UNIQUE INDEX IF NOT EXISTS ix_course_sync_log_user_id ON course_sync_log (user_id);

CREATE INDEX IF NOT EXISTS ix_course_weights_course_id ON course_weights (course_id);

CREATE INDEX IF NOT EXISTS ix_course_weights_id ON course_weights (id);

CREATE INDEX IF NOT EXISTS ix_courses_id ON courses (id);

CREATE INDEX IF NOT EXISTS ix_curriculum_courses_id ON curriculum_courses (id);

CREATE INDEX IF NOT EXISTS ix_curriculum_subjects_id ON curriculum_subjects (id);

CREATE INDEX IF NOT EXISTS ix_curriculum_units_id ON curriculum_units (id);

CREATE INDEX IF NOT EXISTS ix_daily_logs_id ON daily_logs (id);

CREATE INDEX IF NOT EXISTS ix_daily_schedule_items_date ON daily_schedule_items (date);

CREATE INDEX IF NOT EXISTS ix_daily_schedule_items_id ON daily_schedule_items (id);

CREATE INDEX IF NOT EXISTS ix_daily_schedule_items_user_id ON daily_schedule_items (user_id);

CREATE INDEX IF NOT EXISTS ix_diet_plans_id ON diet_plans (id);

CREATE INDEX IF NOT EXISTS ix_document_tags_document_id ON document_tags (document_id);

CREATE INDEX IF NOT EXISTS ix_document_tags_id ON document_tags (id);

CREATE INDEX IF NOT EXISTS ix_document_tags_tag_id ON document_tags (tag_id);

CREATE INDEX IF NOT EXISTS ix_document_tags_user ON document_tags (user_id, document_id);

CREATE INDEX IF NOT EXISTS ix_document_tags_user_id ON document_tags (user_id);

CREATE INDEX IF NOT EXISTS ix_episodic_memory_event_type ON episodic_memory (event_type);

CREATE INDEX IF NOT EXISTS ix_episodic_memory_id ON episodic_memory (id);

CREATE INDEX IF NOT EXISTS ix_episodic_memory_user_created ON episodic_memory (user_id, created_at);

CREATE INDEX IF NOT EXISTS ix_episodic_memory_user_id ON episodic_memory (user_id);

CREATE INDEX IF NOT EXISTS ix_events_id ON events (id);

CREATE INDEX IF NOT EXISTS ix_exams_id ON exams (id);

CREATE INDEX IF NOT EXISTS ix_exercises_id ON exercises (id);

CREATE INDEX IF NOT EXISTS ix_expenses_id ON expenses (id);

CREATE INDEX IF NOT EXISTS ix_fitness_goals_id ON fitness_goals (id);

CREATE INDEX IF NOT EXISTS ix_flashcard_decks_id ON flashcard_decks (id);

CREATE INDEX IF NOT EXISTS ix_flashcards_deck_id ON flashcards (deck_id);

CREATE INDEX IF NOT EXISTS ix_flashcards_id ON flashcards (id);

CREATE INDEX IF NOT EXISTS ix_folder_gap_analysis_folder_id ON folder_gap_analysis (folder_id);

CREATE INDEX IF NOT EXISTS ix_folder_gap_analysis_id ON folder_gap_analysis (id);

CREATE INDEX IF NOT EXISTS ix_folder_gap_analysis_user_id ON folder_gap_analysis (user_id);

CREATE INDEX IF NOT EXISTS ix_gap_analysis_history_analyzed_at ON gap_analysis_history (analyzed_at);

CREATE INDEX IF NOT EXISTS ix_gap_analysis_history_course_id ON gap_analysis_history (course_id);

CREATE INDEX IF NOT EXISTS ix_gap_analysis_history_goal_key ON gap_analysis_history (goal_key);

CREATE INDEX IF NOT EXISTS ix_gap_analysis_history_id ON gap_analysis_history (id);

CREATE INDEX IF NOT EXISTS ix_gap_analysis_history_user_id ON gap_analysis_history (user_id);

CREATE INDEX IF NOT EXISTS ix_gap_history_course ON gap_analysis_history (user_id, scope_type, course_id, analyzed_at);

CREATE INDEX IF NOT EXISTS ix_gap_history_goal ON gap_analysis_history (user_id, scope_type, goal_key, analyzed_at);

CREATE INDEX IF NOT EXISTS ix_goal_gap_analysis_goal_key ON goal_gap_analysis (goal_key);

CREATE INDEX IF NOT EXISTS ix_goal_gap_analysis_id ON goal_gap_analysis (id);

CREATE INDEX IF NOT EXISTS ix_goal_gap_analysis_user_id ON goal_gap_analysis (user_id);

CREATE INDEX IF NOT EXISTS ix_goals_id ON goals (id);

CREATE INDEX IF NOT EXISTS ix_google_tokens_id ON google_tokens (id);

CREATE INDEX IF NOT EXISTS ix_grades_course_id ON grades (course_id);

CREATE INDEX IF NOT EXISTS ix_grades_id ON grades (id);

CREATE INDEX IF NOT EXISTS ix_habit_logs_id ON habit_logs (id);

CREATE INDEX IF NOT EXISTS ix_habits_id ON habits (id);

CREATE INDEX IF NOT EXISTS ix_institutions_id ON institutions (id);

CREATE INDEX IF NOT EXISTS ix_interview_sessions_id ON interview_sessions (id);

CREATE INDEX IF NOT EXISTS ix_interview_sessions_status ON interview_sessions (status);

CREATE INDEX IF NOT EXISTS ix_interview_sessions_user_id ON interview_sessions (user_id);

CREATE INDEX IF NOT EXISTS ix_journal_entries_id ON journal_entries (id);

CREATE INDEX IF NOT EXISTS ix_kb_chunks_doc_seq ON kb_chunks (document_id, seq);

CREATE INDEX IF NOT EXISTS ix_kb_chunks_document_id ON kb_chunks (document_id);

CREATE INDEX IF NOT EXISTS ix_kb_chunks_id ON kb_chunks (id);

CREATE INDEX IF NOT EXISTS ix_kb_chunks_user_id ON kb_chunks (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_citations_document_id ON kb_citations (document_id);

CREATE INDEX IF NOT EXISTS ix_kb_citations_id ON kb_citations (id);

CREATE INDEX IF NOT EXISTS ix_kb_citations_user_id ON kb_citations (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_concepts_id ON kb_concepts (id);

CREATE INDEX IF NOT EXISTS ix_kb_concepts_user_id ON kb_concepts (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_context_overrides_id ON kb_context_overrides (id);

CREATE UNIQUE INDEX IF NOT EXISTS ix_kb_context_overrides_user_id ON kb_context_overrides (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_documents_id ON kb_documents (id);

CREATE INDEX IF NOT EXISTS ix_kb_documents_source_id ON kb_documents (source_id);

CREATE INDEX IF NOT EXISTS ix_kb_documents_source_path ON kb_documents (source_id, path_rel);

CREATE INDEX IF NOT EXISTS ix_kb_documents_status ON kb_documents (status);

CREATE UNIQUE INDEX IF NOT EXISTS ix_kb_documents_user_hash ON kb_documents (user_id, content_hash);

CREATE INDEX IF NOT EXISTS ix_kb_documents_user_id ON kb_documents (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_edges_relation ON kb_edges (relation);

CREATE INDEX IF NOT EXISTS ix_kb_edges_source_document_id ON kb_edges (source_document_id);

CREATE INDEX IF NOT EXISTS ix_kb_edges_target_concept_id ON kb_edges (target_concept_id);

CREATE INDEX IF NOT EXISTS ix_kb_edges_target_document_id ON kb_edges (target_document_id);

CREATE INDEX IF NOT EXISTS ix_kb_edges_user_docs ON kb_edges (user_id, source_document_id, target_document_id);

CREATE INDEX IF NOT EXISTS ix_kb_edges_user_id ON kb_edges (user_id);

CREATE UNIQUE INDEX IF NOT EXISTS ix_kb_embeddings_chunk_id ON kb_embeddings (chunk_id);

CREATE INDEX IF NOT EXISTS ix_kb_embeddings_content_hash ON kb_embeddings (content_hash);

CREATE INDEX IF NOT EXISTS ix_kb_embeddings_id ON kb_embeddings (id);

CREATE INDEX IF NOT EXISTS ix_kb_embeddings_user_chunk ON kb_embeddings (user_id, chunk_id);

CREATE INDEX IF NOT EXISTS ix_kb_embeddings_user_id ON kb_embeddings (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_eval_runs_golden_set ON kb_eval_runs (golden_set);

CREATE INDEX IF NOT EXISTS ix_kb_eval_runs_id ON kb_eval_runs (id);

CREATE INDEX IF NOT EXISTS ix_kb_eval_runs_user_id ON kb_eval_runs (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_flashcard_candidates_document_id ON kb_flashcard_candidates (document_id);

CREATE INDEX IF NOT EXISTS ix_kb_flashcard_candidates_id ON kb_flashcard_candidates (id);

CREATE INDEX IF NOT EXISTS ix_kb_flashcard_candidates_status ON kb_flashcard_candidates (status);

CREATE INDEX IF NOT EXISTS ix_kb_flashcard_candidates_user_id ON kb_flashcard_candidates (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_flashcard_candidates_user_status ON kb_flashcard_candidates (user_id, status);

CREATE INDEX IF NOT EXISTS ix_kb_folders_course_id ON kb_folders (course_id);

CREATE INDEX IF NOT EXISTS ix_kb_folders_id ON kb_folders (id);

CREATE INDEX IF NOT EXISTS ix_kb_folders_parent_id ON kb_folders (parent_id);

CREATE INDEX IF NOT EXISTS ix_kb_folders_source_id ON kb_folders (source_id);

CREATE INDEX IF NOT EXISTS ix_kb_folders_user_course ON kb_folders (user_id, course_id);

CREATE INDEX IF NOT EXISTS ix_kb_folders_user_id ON kb_folders (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_generation_logs_id ON kb_generation_logs (id);

CREATE INDEX IF NOT EXISTS ix_kb_generation_logs_user_day ON kb_generation_logs (user_id, created_at);

CREATE INDEX IF NOT EXISTS ix_kb_generation_logs_user_id ON kb_generation_logs (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_jobs_id ON kb_jobs (id);

CREATE INDEX IF NOT EXISTS ix_kb_jobs_status ON kb_jobs (status);

CREATE INDEX IF NOT EXISTS ix_kb_jobs_user_id ON kb_jobs (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_quality_suggestions_document_id ON kb_quality_suggestions (document_id);

CREATE INDEX IF NOT EXISTS ix_kb_quality_suggestions_id ON kb_quality_suggestions (id);

CREATE INDEX IF NOT EXISTS ix_kb_quality_suggestions_status ON kb_quality_suggestions (status);

CREATE INDEX IF NOT EXISTS ix_kb_quality_suggestions_user_id ON kb_quality_suggestions (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_quality_suggestions_user_status ON kb_quality_suggestions (user_id, status);

CREATE INDEX IF NOT EXISTS ix_kb_quiz_links_document_id ON kb_quiz_links (document_id);

CREATE INDEX IF NOT EXISTS ix_kb_quiz_links_id ON kb_quiz_links (id);

CREATE INDEX IF NOT EXISTS ix_kb_quiz_links_quiz_id ON kb_quiz_links (quiz_id);

CREATE INDEX IF NOT EXISTS ix_kb_quiz_links_user_doc ON kb_quiz_links (user_id, document_id);

CREATE INDEX IF NOT EXISTS ix_kb_quiz_links_user_id ON kb_quiz_links (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_search_events_id ON kb_search_events (id);

CREATE INDEX IF NOT EXISTS ix_kb_search_events_user_id ON kb_search_events (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_search_events_user_time ON kb_search_events (user_id, created_at);

CREATE INDEX IF NOT EXISTS ix_kb_sources_id ON kb_sources (id);

CREATE INDEX IF NOT EXISTS ix_kb_sources_user_id ON kb_sources (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_summaries_document_id ON kb_summaries (document_id);

CREATE INDEX IF NOT EXISTS ix_kb_summaries_id ON kb_summaries (id);

CREATE INDEX IF NOT EXISTS ix_kb_summaries_user_doc ON kb_summaries (user_id, document_id);

CREATE INDEX IF NOT EXISTS ix_kb_summaries_user_id ON kb_summaries (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_tags_id ON kb_tags (id);

CREATE INDEX IF NOT EXISTS ix_kb_tags_user_id ON kb_tags (user_id);

CREATE INDEX IF NOT EXISTS ix_kb_versions_doc_created ON kb_versions (document_id, created_at);

CREATE INDEX IF NOT EXISTS ix_kb_versions_document_id ON kb_versions (document_id);

CREATE INDEX IF NOT EXISTS ix_kb_versions_id ON kb_versions (id);

CREATE INDEX IF NOT EXISTS ix_kb_versions_user_id ON kb_versions (user_id);

CREATE INDEX IF NOT EXISTS ix_labs_id ON labs (id);

CREATE INDEX IF NOT EXISTS ix_labs_lab_date ON labs (lab_date);

CREATE INDEX IF NOT EXISTS ix_labs_status ON labs (status);

CREATE INDEX IF NOT EXISTS ix_labs_subject_id ON labs (subject_id);

CREATE INDEX IF NOT EXISTS ix_labs_user_id ON labs (user_id);

CREATE INDEX IF NOT EXISTS ix_learning_dependencies_id ON learning_dependencies (id);

CREATE INDEX IF NOT EXISTS ix_learning_dependencies_plan_id ON learning_dependencies (plan_id);

CREATE INDEX IF NOT EXISTS ix_learning_dependencies_user_id ON learning_dependencies (user_id);

CREATE INDEX IF NOT EXISTS ix_learning_events_event_type ON learning_events (event_type);

CREATE INDEX IF NOT EXISTS ix_learning_events_id ON learning_events (id);

CREATE INDEX IF NOT EXISTS ix_learning_events_topic_id ON learning_events (topic_id);

CREATE INDEX IF NOT EXISTS ix_learning_events_user_id ON learning_events (user_id);

CREATE INDEX IF NOT EXISTS ix_learning_path_resources_id ON learning_path_resources (id);

CREATE INDEX IF NOT EXISTS ix_learning_path_resources_path_id ON learning_path_resources (path_id);

CREATE INDEX IF NOT EXISTS ix_learning_path_resources_resource_id ON learning_path_resources (resource_id);

CREATE INDEX IF NOT EXISTS ix_learning_paths_crawl_status ON learning_paths (crawl_status);

CREATE INDEX IF NOT EXISTS ix_learning_paths_id ON learning_paths (id);

CREATE INDEX IF NOT EXISTS ix_learning_paths_plan_id ON learning_paths (plan_id);

CREATE INDEX IF NOT EXISTS ix_learning_paths_user_id ON learning_paths (user_id);

CREATE INDEX IF NOT EXISTS ix_learning_plans_goal_key ON learning_plans (goal_key);

CREATE INDEX IF NOT EXISTS ix_learning_plans_id ON learning_plans (id);

CREATE INDEX IF NOT EXISTS ix_learning_plans_status ON learning_plans (status);

CREATE INDEX IF NOT EXISTS ix_learning_plans_user_id ON learning_plans (user_id);

CREATE INDEX IF NOT EXISTS ix_learning_resources_crawl_status ON learning_resources (crawl_status);

CREATE INDEX IF NOT EXISTS ix_learning_resources_id ON learning_resources (id);

CREATE INDEX IF NOT EXISTS ix_learning_resources_plan_id ON learning_resources (plan_id);

CREATE INDEX IF NOT EXISTS ix_learning_resources_url_key ON learning_resources (url_key);

CREATE INDEX IF NOT EXISTS ix_learning_resources_user_id ON learning_resources (user_id);

CREATE INDEX IF NOT EXISTS ix_learning_tasks_id ON learning_tasks (id);

CREATE INDEX IF NOT EXISTS ix_learning_tasks_plan_id ON learning_tasks (plan_id);

CREATE INDEX IF NOT EXISTS ix_learning_tasks_user_id ON learning_tasks (user_id);

CREATE INDEX IF NOT EXISTS ix_learning_user_topic_created ON learning_events (user_id, topic_id, created_at);

CREATE INDEX IF NOT EXISTS ix_life_areas_id ON life_areas (id);

CREATE INDEX IF NOT EXISTS ix_materials_id ON materials (id);

CREATE INDEX IF NOT EXISTS ix_micro_sessions_id ON micro_sessions (id);

CREATE INDEX IF NOT EXISTS ix_micro_sessions_status ON micro_sessions (status);

CREATE INDEX IF NOT EXISTS ix_micro_sessions_topic_id ON micro_sessions (topic_id);

CREATE INDEX IF NOT EXISTS ix_micro_sessions_user_id ON micro_sessions (user_id);

CREATE INDEX IF NOT EXISTS ix_missing_note_suggestions_concept_id ON missing_note_suggestions (concept_id);

CREATE INDEX IF NOT EXISTS ix_missing_note_suggestions_id ON missing_note_suggestions (id);

CREATE INDEX IF NOT EXISTS ix_missing_note_suggestions_status ON missing_note_suggestions (status);

CREATE INDEX IF NOT EXISTS ix_missing_note_suggestions_topic_id ON missing_note_suggestions (topic_id);

CREATE INDEX IF NOT EXISTS ix_missing_note_suggestions_user_id ON missing_note_suggestions (user_id);

CREATE INDEX IF NOT EXISTS ix_missing_notes_user_status ON missing_note_suggestions (user_id, status);

CREATE INDEX IF NOT EXISTS ix_mission_tasks_id ON mission_tasks (id);

CREATE INDEX IF NOT EXISTS ix_missions_id ON missions (id);

CREATE INDEX IF NOT EXISTS ix_mistake_analyses_id ON mistake_analyses (id);

CREATE INDEX IF NOT EXISTS ix_mistake_analyses_question_id ON mistake_analyses (question_id);

CREATE INDEX IF NOT EXISTS ix_mistake_analyses_user_id ON mistake_analyses (user_id);

CREATE INDEX IF NOT EXISTS ix_mock_test_attempts_id ON mock_test_attempts (id);

CREATE INDEX IF NOT EXISTS ix_mock_test_attempts_mock_test_id ON mock_test_attempts (mock_test_id);

CREATE INDEX IF NOT EXISTS ix_mock_test_attempts_user_id ON mock_test_attempts (user_id);

CREATE INDEX IF NOT EXISTS ix_mock_tests_id ON mock_tests (id);

CREATE INDEX IF NOT EXISTS ix_mock_tests_status ON mock_tests (status);

CREATE INDEX IF NOT EXISTS ix_mock_tests_subject_id ON mock_tests (subject_id);

CREATE INDEX IF NOT EXISTS ix_mock_tests_user_id ON mock_tests (user_id);

CREATE INDEX IF NOT EXISTS ix_mood_logs_id ON mood_logs (id);

CREATE INDEX IF NOT EXISTS ix_mood_logs_logged_at ON mood_logs (logged_at);

CREATE INDEX IF NOT EXISTS ix_mood_logs_user_id ON mood_logs (user_id);

CREATE INDEX IF NOT EXISTS ix_muscle_groups_id ON muscle_groups (id);

CREATE INDEX IF NOT EXISTS ix_notes_id ON notes (id);

CREATE INDEX IF NOT EXISTS ix_notifications_id ON notifications (id);

CREATE INDEX IF NOT EXISTS ix_notifications_user_id ON notifications (user_id);

CREATE INDEX IF NOT EXISTS ix_outdated_notes_document_id ON outdated_notes (document_id);

CREATE INDEX IF NOT EXISTS ix_outdated_notes_id ON outdated_notes (id);

CREATE INDEX IF NOT EXISTS ix_outdated_notes_reason ON outdated_notes (reason);

CREATE INDEX IF NOT EXISTS ix_outdated_notes_status ON outdated_notes (status);

CREATE INDEX IF NOT EXISTS ix_outdated_notes_user_id ON outdated_notes (user_id);

CREATE INDEX IF NOT EXISTS ix_outdated_notes_user_status ON outdated_notes (user_id, status);

CREATE INDEX IF NOT EXISTS ix_personal_records_id ON personal_records (id);

CREATE INDEX IF NOT EXISTS ix_pomodoro_sessions_id ON pomodoro_sessions (id);

CREATE INDEX IF NOT EXISTS ix_portswigger_sessions_id ON portswigger_sessions (id);

CREATE UNIQUE INDEX IF NOT EXISTS ix_portswigger_sessions_user_id ON portswigger_sessions (user_id);

CREATE INDEX IF NOT EXISTS ix_practice_adaptive_state_id ON practice_adaptive_state (id);

CREATE INDEX IF NOT EXISTS ix_practice_adaptive_state_topic_id ON practice_adaptive_state (topic_id);

CREATE INDEX IF NOT EXISTS ix_practice_adaptive_state_user_id ON practice_adaptive_state (user_id);

CREATE INDEX IF NOT EXISTS ix_practice_questions_id ON practice_questions (id);

CREATE INDEX IF NOT EXISTS ix_practice_questions_question_hash ON practice_questions (question_hash);

CREATE INDEX IF NOT EXISTS ix_practice_questions_status ON practice_questions (status);

CREATE INDEX IF NOT EXISTS ix_practice_questions_topic_id ON practice_questions (topic_id);

CREATE INDEX IF NOT EXISTS ix_practice_questions_user_id ON practice_questions (user_id);

CREATE INDEX IF NOT EXISTS ix_project_tasks_id ON project_tasks (id);

CREATE INDEX IF NOT EXISTS ix_projects_id ON projects (id);

CREATE INDEX IF NOT EXISTS ix_prompt_versions_feature ON prompt_versions (feature);

CREATE INDEX IF NOT EXISTS ix_prompt_versions_id ON prompt_versions (id);

CREATE INDEX IF NOT EXISTS ix_quest_tasks_id ON quest_tasks (id);

CREATE INDEX IF NOT EXISTS ix_quests_id ON quests (id);

CREATE INDEX IF NOT EXISTS ix_quiz_attempts_id ON quiz_attempts (id);

CREATE INDEX IF NOT EXISTS ix_reflections_id ON reflections (id);

CREATE INDEX IF NOT EXISTS ix_reflections_user_id ON reflections (user_id);

CREATE INDEX IF NOT EXISTS ix_reflections_user_week ON reflections (user_id, week_start);

CREATE INDEX IF NOT EXISTS ix_reminders_id ON reminders (id);

CREATE INDEX IF NOT EXISTS ix_revision_schedule_due_date ON revision_schedule (due_date);

CREATE INDEX IF NOT EXISTS ix_revision_schedule_id ON revision_schedule (id);

CREATE INDEX IF NOT EXISTS ix_revision_schedule_topic_id ON revision_schedule (topic_id);

CREATE INDEX IF NOT EXISTS ix_revision_schedule_user_id ON revision_schedule (user_id);

CREATE INDEX IF NOT EXISTS ix_rewards_id ON rewards (id);

CREATE INDEX IF NOT EXISTS ix_roadmaps_id ON roadmaps (id);

CREATE INDEX IF NOT EXISTS ix_roadmaps_status ON roadmaps (status);

CREATE INDEX IF NOT EXISTS ix_roadmaps_subject_id ON roadmaps (subject_id);

CREATE INDEX IF NOT EXISTS ix_roadmaps_user_id ON roadmaps (user_id);

CREATE INDEX IF NOT EXISTS ix_schedule_events_id ON schedule_events (id);

CREATE INDEX IF NOT EXISTS ix_schedules_id ON schedules (id);

CREATE INDEX IF NOT EXISTS ix_sleep_logs_date ON sleep_logs (date);

CREATE INDEX IF NOT EXISTS ix_sleep_logs_id ON sleep_logs (id);

CREATE INDEX IF NOT EXISTS ix_sleep_logs_user_id ON sleep_logs (user_id);

CREATE INDEX IF NOT EXISTS ix_study_plans_id ON study_plans (id);

CREATE INDEX IF NOT EXISTS ix_subject_profiles_id ON subject_profiles (id);

CREATE INDEX IF NOT EXISTS ix_subject_profiles_status ON subject_profiles (status);

CREATE INDEX IF NOT EXISTS ix_subject_profiles_user_id ON subject_profiles (user_id);

CREATE INDEX IF NOT EXISTS ix_summaries_id ON summaries (id);

CREATE UNIQUE INDEX IF NOT EXISTS ix_summaries_key ON summaries ("key");

CREATE INDEX IF NOT EXISTS ix_tasks_id ON tasks (id);

CREATE INDEX IF NOT EXISTS ix_topic_dependencies_id ON topic_dependencies (id);

CREATE INDEX IF NOT EXISTS ix_topic_dependencies_postreq_topic_id ON topic_dependencies (postreq_topic_id);

CREATE INDEX IF NOT EXISTS ix_topic_dependencies_prereq_topic_id ON topic_dependencies (prereq_topic_id);

CREATE INDEX IF NOT EXISTS ix_topic_dependencies_subject_id ON topic_dependencies (subject_id);

CREATE INDEX IF NOT EXISTS ix_topic_dependencies_user_id ON topic_dependencies (user_id);

CREATE INDEX IF NOT EXISTS ix_topics_id ON topics (id);

CREATE INDEX IF NOT EXISTS ix_topics_normalized_name ON topics (normalized_name);

CREATE INDEX IF NOT EXISTS ix_topics_status ON topics (status);

CREATE INDEX IF NOT EXISTS ix_topics_subject_id ON topics (subject_id);

CREATE INDEX IF NOT EXISTS ix_topics_unit_id ON topics (unit_id);

CREATE INDEX IF NOT EXISTS ix_topics_user_id ON topics (user_id);

CREATE INDEX IF NOT EXISTS ix_tutor_messages_id ON tutor_messages (id);

CREATE INDEX IF NOT EXISTS ix_tutor_messages_session_id ON tutor_messages (session_id);

CREATE INDEX IF NOT EXISTS ix_tutor_messages_user_id ON tutor_messages (user_id);

CREATE INDEX IF NOT EXISTS ix_tutor_sessions_id ON tutor_sessions (id);

CREATE INDEX IF NOT EXISTS ix_tutor_sessions_user_id ON tutor_sessions (user_id);

CREATE INDEX IF NOT EXISTS ix_user_memory_concept_id ON user_memory (concept_id);

CREATE INDEX IF NOT EXISTS ix_user_memory_id ON user_memory (id);

CREATE INDEX IF NOT EXISTS ix_user_memory_user_id ON user_memory (user_id);

CREATE INDEX IF NOT EXISTS ix_user_memory_user_strength ON user_memory (user_id, strength);

CREATE INDEX IF NOT EXISTS ix_user_preferences_id ON user_preferences (id);

CREATE UNIQUE INDEX IF NOT EXISTS ix_user_preferences_user_id ON user_preferences (user_id);

CREATE INDEX IF NOT EXISTS ix_user_skills_id ON user_skills (id);

CREATE INDEX IF NOT EXISTS ix_user_skills_skill_id ON user_skills (skill_id);

CREATE INDEX IF NOT EXISTS ix_user_skills_user_id ON user_skills (user_id);

CREATE INDEX IF NOT EXISTS ix_users_id ON users (id);

CREATE INDEX IF NOT EXISTS ix_workout_splits_id ON workout_splits (id);

CREATE INDEX IF NOT EXISTS ix_workouts_id ON workouts (id);

CREATE TRIGGER IF NOT EXISTS kb_fts_ad AFTER DELETE ON kb_chunks BEGIN
                    DELETE FROM kb_fts WHERE rowid = old.id;
                END;

CREATE TRIGGER IF NOT EXISTS kb_fts_ai AFTER INSERT ON kb_chunks BEGIN
                    INSERT INTO kb_fts(rowid, content, user_id, document_id, chunk_id, seq)
                    VALUES (new.id, new.content, new.user_id, new.document_id, new.id, new.seq);
                END;

CREATE TRIGGER IF NOT EXISTS kb_fts_au AFTER UPDATE ON kb_chunks BEGIN
                    DELETE FROM kb_fts WHERE rowid = old.id;
                    INSERT INTO kb_fts(rowid, content, user_id, document_id, chunk_id, seq)
                    VALUES (new.id, new.content, new.user_id, new.document_id, new.id, new.seq);
                END;
