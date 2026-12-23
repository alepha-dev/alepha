CREATE TABLE `analytics_tabs` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`name` text NOT NULL,
	`dataset` text NOT NULL,
	`metric` text NOT NULL,
	`dimension` text NOT NULL,
	`filters` text DEFAULT '{}' NOT NULL,
	`created_by` text
);
