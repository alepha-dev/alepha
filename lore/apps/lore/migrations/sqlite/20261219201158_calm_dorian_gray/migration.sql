DELETE FROM `code_commit_parents` WHERE `repository_id` IN (
  SELECT cr.`id` FROM `code_repositories` cr
  WHERE cr.`id` != (
    SELECT keep.`id` FROM `code_repositories` keep
    LEFT JOIN `project_repositories` pr ON pr.`project_id` = keep.`project_id` AND pr.`code_provider` = 'lore' AND pr.`repository_id` = keep.`id` AND pr.`disconnected_at` IS NULL
    LEFT JOIN `projects` p ON p.`id` = keep.`project_id`
    WHERE keep.`project_id` = cr.`project_id`
    ORDER BY (CASE WHEN pr.`id` IS NOT NULL THEN 0 ELSE 1 END), (CASE WHEN keep.`slug` = p.`slug` THEN 0 ELSE 1 END), keep.`id` ASC
    LIMIT 1
  )
);--> statement-breakpoint
DELETE FROM `code_commit_paths` WHERE `repository_id` IN (
  SELECT cr.`id` FROM `code_repositories` cr
  WHERE cr.`id` != (
    SELECT keep.`id` FROM `code_repositories` keep
    LEFT JOIN `project_repositories` pr ON pr.`project_id` = keep.`project_id` AND pr.`code_provider` = 'lore' AND pr.`repository_id` = keep.`id` AND pr.`disconnected_at` IS NULL
    LEFT JOIN `projects` p ON p.`id` = keep.`project_id`
    WHERE keep.`project_id` = cr.`project_id`
    ORDER BY (CASE WHEN pr.`id` IS NOT NULL THEN 0 ELSE 1 END), (CASE WHEN keep.`slug` = p.`slug` THEN 0 ELSE 1 END), keep.`id` ASC
    LIMIT 1
  )
);--> statement-breakpoint
DELETE FROM `code_blame_cache` WHERE `repository_id` IN (
  SELECT cr.`id` FROM `code_repositories` cr
  WHERE cr.`id` != (
    SELECT keep.`id` FROM `code_repositories` keep
    LEFT JOIN `project_repositories` pr ON pr.`project_id` = keep.`project_id` AND pr.`code_provider` = 'lore' AND pr.`repository_id` = keep.`id` AND pr.`disconnected_at` IS NULL
    LEFT JOIN `projects` p ON p.`id` = keep.`project_id`
    WHERE keep.`project_id` = cr.`project_id`
    ORDER BY (CASE WHEN pr.`id` IS NOT NULL THEN 0 ELSE 1 END), (CASE WHEN keep.`slug` = p.`slug` THEN 0 ELSE 1 END), keep.`id` ASC
    LIMIT 1
  )
);--> statement-breakpoint
DELETE FROM `code_commits` WHERE `repository_id` IN (
  SELECT cr.`id` FROM `code_repositories` cr
  WHERE cr.`id` != (
    SELECT keep.`id` FROM `code_repositories` keep
    LEFT JOIN `project_repositories` pr ON pr.`project_id` = keep.`project_id` AND pr.`code_provider` = 'lore' AND pr.`repository_id` = keep.`id` AND pr.`disconnected_at` IS NULL
    LEFT JOIN `projects` p ON p.`id` = keep.`project_id`
    WHERE keep.`project_id` = cr.`project_id`
    ORDER BY (CASE WHEN pr.`id` IS NOT NULL THEN 0 ELSE 1 END), (CASE WHEN keep.`slug` = p.`slug` THEN 0 ELSE 1 END), keep.`id` ASC
    LIMIT 1
  )
);--> statement-breakpoint
DELETE FROM `code_repositories` WHERE `id` IN (
  SELECT cr.`id` FROM `code_repositories` cr
  WHERE cr.`id` != (
    SELECT keep.`id` FROM `code_repositories` keep
    LEFT JOIN `project_repositories` pr ON pr.`project_id` = keep.`project_id` AND pr.`code_provider` = 'lore' AND pr.`repository_id` = keep.`id` AND pr.`disconnected_at` IS NULL
    LEFT JOIN `projects` p ON p.`id` = keep.`project_id`
    WHERE keep.`project_id` = cr.`project_id`
    ORDER BY (CASE WHEN pr.`id` IS NOT NULL THEN 0 ELSE 1 END), (CASE WHEN keep.`slug` = p.`slug` THEN 0 ELSE 1 END), keep.`id` ASC
    LIMIT 1
  )
);--> statement-breakpoint
DROP INDEX `code_repositories_project_id_slug_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `code_repositories_project_id_idx` ON `code_repositories` (`project_id`);--> statement-breakpoint
UPDATE `pull_requests`
SET `url` = substr(`url`, 1, instr(`url`, '/code/') + 5) || substr(`url`, instr(`url`, '/pulls/') + 1)
WHERE `code_provider` = 'lore' AND instr(`url`, '/code/') > 0 AND instr(`url`, '/pulls/') > instr(`url`, '/code/') + 5;