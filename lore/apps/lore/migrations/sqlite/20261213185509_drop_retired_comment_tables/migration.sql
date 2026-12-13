DROP INDEX `feedback_comments_feedback_id_created_at_idx`;--> statement-breakpoint
DROP INDEX `quest_comments_created_at_idx`;--> statement-breakpoint
DROP INDEX `requirements_comments_subject_kind_subject_id_created_at_idx`;--> statement-breakpoint
-- alepha-allow-drop-table: retired by #E185, every row copied to comments (132/132 matched on the 2026-12-10 production backup); leaf table referenced by nothing
DROP TABLE `feedback_comments`;--> statement-breakpoint
-- alepha-allow-drop-table: retired by #E185, every row copied to comments (3040/3040 matched on the 2026-12-10 production backup); leaf table referenced by nothing
DROP TABLE `quest_comments`;--> statement-breakpoint
-- alepha-allow-drop-table: retired by #E185, every row copied to comments (1/1 matched on the 2026-12-10 production backup); leaf table referenced by nothing
DROP TABLE `requirements_comments`;