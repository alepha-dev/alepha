CREATE TYPE "machine_projects_new_runs_enum" AS ENUM('auto', 'spare', 'named');--> statement-breakpoint
ALTER TABLE "machine_projects" ADD COLUMN "new_runs" "machine_projects_new_runs_enum" DEFAULT 'auto'::"machine_projects_new_runs_enum" NOT NULL;--> statement-breakpoint
-- #Q6749 (#E274): every machine has a row in its home project, so that every
-- machine has a New runs value there. `listWithLoans` accepted a home machine
-- with none.
INSERT INTO "machine_projects" ("created_at", "machine_id", "project_id", "new_runs")
SELECT m."created_at", m."id", m."project_id", 'auto' FROM "machines" m
WHERE NOT EXISTS (
  SELECT 1 FROM "machine_projects" mp
  WHERE mp."machine_id" = m."id" AND mp."project_id" = m."project_id"
);--> statement-breakpoint
-- In a project that has a machine used by default today (one that runs jobs,
-- or a default CI machine), every machine becomes Spare first.
UPDATE "machine_projects" SET "new_runs" = 'spare'
WHERE "project_id" IN (
  SELECT a."project_id" FROM "machine_projects" a
  JOIN "machine_inventories" i ON i."machine_id" = a."machine_id"
  WHERE jsonb_typeof(i."data" -> 'runners') = 'object'
    AND (i."data" -> 'runners' ->> 'error') IS NULL
  UNION
  SELECT p."id" FROM "projects" p
  JOIN "machine_projects" a ON a."project_id" = p."id" AND a."machine_id" = p."default_ci_machine_id"
);--> statement-breakpoint
-- Then the machine used by default today becomes Auto: the default set by
-- hand while it still runs jobs there, else the oldest that does (its
-- createdAt at home, the loan's elsewhere), as `HostJobs.defaultAgentHost`
-- chose it; and the default CI machine too.
UPDATE "machine_projects" SET "new_runs" = 'auto'
WHERE "machine_id" = (
  SELECT p."default_ci_machine_id" FROM "projects" p
  WHERE p."id" = "machine_projects"."project_id"
)
OR "machine_id" = COALESCE(
  (
    SELECT p."default_machine_id" FROM "projects" p
    JOIN "machine_projects" a ON a."project_id" = p."id" AND a."machine_id" = p."default_machine_id"
    JOIN "machine_inventories" i ON i."machine_id" = a."machine_id"
    WHERE p."id" = "machine_projects"."project_id"
      AND jsonb_typeof(i."data" -> 'runners') = 'object'
      AND (i."data" -> 'runners' ->> 'error') IS NULL
  ),
  (
    SELECT a."machine_id" FROM "machine_projects" a
    JOIN "machines" m ON m."id" = a."machine_id"
    JOIN "machine_inventories" i ON i."machine_id" = a."machine_id"
    WHERE a."project_id" = "machine_projects"."project_id"
      AND jsonb_typeof(i."data" -> 'runners') = 'object'
      AND (i."data" -> 'runners' ->> 'error') IS NULL
    ORDER BY CASE WHEN m."project_id" = a."project_id" THEN m."created_at" ELSE a."created_at" END, m."slug"
    LIMIT 1
  )
);
