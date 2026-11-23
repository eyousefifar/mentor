CREATE TABLE `discovery_targets` (
	`session_id` text PRIMARY KEY NOT NULL,
	`knu_id` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`formulation_json` text,
	`last_move` text,
	`permission` text DEFAULT 'none' NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`knu_id`) REFERENCES `knowledge_units`(`id`) ON UPDATE no action ON DELETE no action
);
