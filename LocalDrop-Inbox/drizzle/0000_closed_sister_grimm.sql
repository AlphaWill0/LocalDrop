CREATE TABLE `transfers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`size` integer NOT NULL,
	`offset` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'uploading' NOT NULL,
	`path` text,
	`updated` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `transfer_queue` ON `transfers` (`status`,`updated`);