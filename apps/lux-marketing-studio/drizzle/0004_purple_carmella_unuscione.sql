CREATE TABLE `marketing_events` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign` text NOT NULL,
	`kind` text NOT NULL,
	`created` text NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `marketing_records` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`value` text NOT NULL,
	`revision` text NOT NULL
);
