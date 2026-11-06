CREATE TABLE `agent_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text,
	`stage` text,
	`model` text,
	`prompt_version` text,
	`usage_in` integer,
	`usage_out` integer,
	`trace_json` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `eval_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`config_hash` text,
	`scores_json` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`state` text DEFAULT 'queued' NOT NULL,
	`payload_json` text,
	`checkpoint_json` text,
	`budget_json` text,
	`error` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `knowledge_units` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`passage_ids` text,
	`fact` text NOT NULL,
	`summary` text,
	`keywords` text,
	`entities` text,
	`locators` text,
	`related` text,
	`model` text,
	`prompt_version` text,
	`usage` text,
	`hash` text,
	`is_current` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `memory_events` (
	`id` text PRIMARY KEY NOT NULL,
	`memory_fact_id` text NOT NULL,
	`op` text NOT NULL,
	`reason` text,
	`payload_json` text,
	`ts` text,
	FOREIGN KEY (`memory_fact_id`) REFERENCES `memory_facts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `memory_facts` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text,
	`subject` text,
	`predicate` text,
	`content` text NOT NULL,
	`valid_from` text,
	`valid_until` text,
	`status` text DEFAULT 'active' NOT NULL,
	`decay_class` text,
	`superseded_by` text,
	`last_accessed` text,
	`confidence` real,
	`source_message_id` text,
	`hash` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`source_message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `mentors` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`bio` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`role` text NOT NULL,
	`content` text NOT NULL,
	`answer_json` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pages` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`page_no` integer NOT NULL,
	`text` text NOT NULL,
	`image_path` text,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `passages` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`node_path` text,
	`page_from` integer,
	`line_from` integer,
	`page_to` integer,
	`line_to` integer,
	`char_start` integer,
	`char_end` integer,
	`text` text NOT NULL,
	`token_count` integer,
	`policy_version` text,
	`lineage_id` text,
	`hash` text,
	`is_current` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `quotes` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text,
	`passage_id` text NOT NULL,
	`knu_id` text,
	`quote` text NOT NULL,
	`verified` integer DEFAULT 0 NOT NULL,
	`locators_json` text,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`passage_id`) REFERENCES `passages`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`knu_id`) REFERENCES `knowledge_units`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `reflections` (
	`id` text PRIMARY KEY NOT NULL,
	`period_start` text,
	`period_end` text,
	`digest` text,
	`insights` text,
	`ops_json` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text,
	`mode` text DEFAULT 'advice' NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sources` (
	`id` text PRIMARY KEY NOT NULL,
	`mentor_id` text NOT NULL,
	`kind` text NOT NULL,
	`title` text,
	`url` text,
	`content_hash` text,
	`version` integer DEFAULT 1 NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`policy_version` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`mentor_id`) REFERENCES `mentors`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `themes` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`strength` real,
	`status` text
);
