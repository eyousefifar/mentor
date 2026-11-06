CREATE TABLE `embedding_cache` (
	`key` text PRIMARY KEY NOT NULL,
	`model` text NOT NULL,
	`dim` integer NOT NULL,
	`role` text NOT NULL,
	`vector_json` text NOT NULL,
	`created_at` text NOT NULL
);
