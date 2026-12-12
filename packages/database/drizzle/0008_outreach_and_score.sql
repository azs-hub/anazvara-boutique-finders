CREATE TABLE `outreach_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`business_id` integer NOT NULL,
	`contacted_at` text NOT NULL,
	`channel` text NOT NULL,
	`direction` text NOT NULL,
	`outcome` text,
	`note` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "outreach_log_channel_check" CHECK("channel" in ('email', 'instagram', 'phone', 'whatsapp', 'in_person')),
	CONSTRAINT "outreach_log_direction_check" CHECK("direction" in ('outbound', 'inbound')),
	CONSTRAINT "outreach_log_outcome_check" CHECK("outcome" in ('replied', 'interested', 'declined', 'no_answer'))
);
--> statement-breakpoint
CREATE INDEX `outreach_log_business_id_contacted_at_idx` ON `outreach_log` (`business_id`,`contacted_at`);--> statement-breakpoint
ALTER TABLE `businesses` ADD `fit_reason` text;--> statement-breakpoint
ALTER TABLE `businesses` ADD `flags` text;--> statement-breakpoint
ALTER TABLE `businesses` ADD `scored_at` text;--> statement-breakpoint
ALTER TABLE `businesses` ADD `notes` text;