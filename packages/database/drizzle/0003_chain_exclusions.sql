CREATE TABLE `chain_exclusions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`term` text NOT NULL,
	`match_type` text NOT NULL,
	`country` text NOT NULL,
	`category` text,
	`parent_company` text,
	`active` integer DEFAULT true NOT NULL,
	`notes` text,
	CONSTRAINT "chain_exclusions_match_type_check" CHECK("match_type" in ('word', 'prefix', 'exact', 'substring')),
	CONSTRAINT "chain_exclusions_country_check" CHECK("country" in ('GLOBAL', 'IN', 'DE', 'FR'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chain_exclusions_term_country_unique` ON `chain_exclusions` (`term`,`country`);