CREATE TABLE `rewrite_cache` (
	`key` text PRIMARY KEY NOT NULL,
	`facets_json` text NOT NULL,
	`subqueries_json` text NOT NULL,
	`filters_json` text NOT NULL,
	`created_at` text NOT NULL
);
