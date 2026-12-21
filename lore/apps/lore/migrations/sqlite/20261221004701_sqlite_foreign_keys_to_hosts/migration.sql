-- #Q5790: `20261114021313_errors_and_hosts` renamed `estates` to `hosts`.
-- A SQLite running with `legacy_alter_table` on (the build some platforms
-- ship) renamed the table without rewriting the foreign keys that point at
-- it, so `app_instances`, `host_commands`, `stack_environments` and `stacks`
-- kept `REFERENCES estates` and every write checking them fails.
--
-- Three renames, no rebuild and no data touched: with legacy mode off a
-- rename rewrites every `REFERENCES` to the renamed table. `hosts` goes to a
-- free name and then to `estates`, so that every key, the dangling ones and
-- the good ones alike, now names `estates`; the last rename takes them all
-- to `hosts`. On a database whose keys were already right it changes
-- nothing.
PRAGMA legacy_alter_table=OFF;--> statement-breakpoint
ALTER TABLE `hosts` RENAME TO `hosts_q5790`;--> statement-breakpoint
ALTER TABLE `hosts_q5790` RENAME TO `estates`;--> statement-breakpoint
ALTER TABLE `estates` RENAME TO `hosts`;
