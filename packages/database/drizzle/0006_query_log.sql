CREATE TABLE `query_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`provider` text NOT NULL,
	`place_key` text NOT NULL,
	`query_text` text NOT NULL,
	`tier` text NOT NULL,
	`run_id` integer NOT NULL,
	`done_at` text NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `query_log_provider_place_query_tier_unique` ON `query_log` (`provider`,`place_key`,`query_text`,`tier`);