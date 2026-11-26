CREATE TABLE `business_merges` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`survivor_id` integer NOT NULL,
	`merged_id` integer NOT NULL,
	`run_id` integer,
	`merged_at` text NOT NULL,
	`confidence` text NOT NULL,
	`reason` text NOT NULL,
	`snapshot` text NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "business_merges_confidence_check" CHECK("confidence" in ('high', 'medium'))
);
--> statement-breakpoint
CREATE INDEX `business_merges_survivor_id_idx` ON `business_merges` (`survivor_id`);--> statement-breakpoint
CREATE INDEX `business_merges_merged_id_idx` ON `business_merges` (`merged_id`);--> statement-breakpoint
ALTER TABLE `businesses` ADD `website` text;