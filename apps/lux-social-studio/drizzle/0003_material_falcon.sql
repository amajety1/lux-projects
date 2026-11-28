CREATE TABLE `social_media` (
	`id` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `social_posts` (
	`id` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`revision` text NOT NULL,
	`state` text NOT NULL
);
