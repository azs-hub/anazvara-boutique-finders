PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_sightings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`business_id` integer,
	`source` text NOT NULL,
	`external_id` text NOT NULL,
	`place_key` text NOT NULL,
	`run_id` integer NOT NULL,
	`source_url` text,
	`query` text,
	`name` text,
	`address` text,
	`lat` real,
	`lng` real,
	`phone` text,
	`website` text,
	`instagram` text,
	`coords_expire_at` text,
	`raw_json` text NOT NULL,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "sightings_source_check" CHECK("source" in ('osm', 'places', 'searxng', 'exa', 'tavily', 'guide', 'website', 'manual'))
);
--> statement-breakpoint
INSERT INTO `__new_sightings`("id", "business_id", "source", "external_id", "place_key", "run_id", "source_url", "query", "name", "address", "lat", "lng", "phone", "website", "instagram", "coords_expire_at", "raw_json") SELECT "id", "business_id", "source", "external_id", "place_key", "run_id", "source_url", "query", "name", "address", "lat", "lng", "phone", "website", "instagram", "coords_expire_at", "raw_json" FROM `sightings`;--> statement-breakpoint
DROP TABLE `sightings`;--> statement-breakpoint
ALTER TABLE `__new_sightings` RENAME TO `sightings`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `sightings_source_external_id_place_key_unique` ON `sightings` (`source`,`external_id`,`place_key`);--> statement-breakpoint
CREATE INDEX `sightings_business_id_idx` ON `sightings` (`business_id`);--> statement-breakpoint
CREATE INDEX `sightings_unmerged_idx` ON `sightings` (`id`) WHERE "sightings"."business_id" is null;