import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import {
  GITHUB_BASE_URL,
  codeProviderSchema,
} from "../schemas/codeProviderSchema.ts";
import { projects } from "./projects.ts";
import { users } from "./users.ts";

export const PULL_REQUEST_STATES = [
  "open",
  "draft",
  "merged",
  "closed",
] as const;

export const PULL_REQUEST_CHECKS = [
  "none",
  "pending",
  "passing",
  "failing",
] as const;

export const PULL_REQUEST_REVIEWS = [
  "none",
  "requested",
  "approved",
  "changes_requested",
] as const;

/**
 * A pull request Lore knows, of a connected project's repository (#Q4367,
 * epic #E177): GitHub's state, kept from its deliveries, never read from
 * GitHub when a page asks.
 *
 * Core's table, though Plan attaches pull requests to quests: the agent job
 * page (Prompts, #Q4369) and the events (Plan, #Q4368) both read it, and
 * neither package may import the other. Written by `PullRequestStateService`
 * from `pull_request`, `pull_request_review`, `check_suite`, `check_run`,
 * `status` and `workflow_run` deliveries.
 *
 * The record on a quest or an epic (a JSON entry with a URL) is matched to
 * its row on read, by repository and number; no column is added to quests.
 *
 * ⚠️ Every text here came from GitHub: title, branches, logins and check
 * names are data, capped when written and escaped where shown.
 */
export const pullRequests = $entity({
  name: "pull_requests",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * The forge (#E208): a GitLab merge request is a row too, its `number`
     * the merge request's `iid`.
     */
    codeProvider: db.default(
      codeProviderSchema.meta({ mode: "text" }),
      "github",
    ),
    baseUrl: db.default(z.string().min(1).max(255), GITHUB_BASE_URL),
    repositoryId: z.integer(),
    /**
     * `owner/name` (a GitLab `fullPath`) when the row was last written: a
     * record made before a rename still finds its row through the
     * connection's former names.
     */
    repository: z.string().max(1000),
    /**
     * The forge's own global id of the pull request (GitLab's merge request
     * `id`, not its `iid`). Was `githubId` until #E208.
     */
    externalId: z.int64().optional(),
    number: z.integer(),
    title: z.string().max(500),
    url: z.string().max(500),
    authorLogin: z.string().max(100).optional(),
    authorGithubId: z.integer().optional(),
    /**
     * Retired in #Q5367 (pull requests are trusted by default): kept as an
     * unused nullable column until the next baseline collapse because its
     * foreign key would force a SQLite table rebuild of `pull_requests`,
     * which `migration-safety.spec.ts` forbids.
     */
    trustedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    headRef: z.string().max(255),
    baseRef: z.string().max(255),
    headSha: z.string().max(64),
    state: z.enum(PULL_REQUEST_STATES).meta({ mode: "text" }),
    /**
     * In GitHub's merge queue (`enqueued`, until `dequeued`).
     */
    queued: z.boolean().optional(),
    /**
     * Whether the current head modifies any file under `.github/workflows/`
     * (#Q5413, #Q5570): cached when the lander inspects the pull request's
     * files, and reset on a new head sha. Blocks automated landing and `fix-pr`
     * only when the GitHub App installation has not granted `workflows: "write"`.
     */
    workflows: z.boolean().optional(),
    checks: z.enum(PULL_REQUEST_CHECKS).meta({ mode: "text" }),
    review: z.enum(PULL_REQUEST_REVIEWS).meta({ mode: "text" }),
    /**
     * `behind`, `dirty` (in conflict), `clean`, ... as the last delivery
     * said; GitHub often sends `unknown`, which is not kept.
     */
    mergeableState: z.string().max(20).optional(),
    /**
     * The current head's check suites (`id -> status:conclusion`) and the
     * latest commit status per context (`context -> state`), from which the
     * rollup is computed. Reset on a new head sha.
     */
    suites: z.record(z.string(), z.string().max(64)).optional(),
    statuses: z.record(z.string(), z.string().max(20)).optional(),
    /**
     * The current head's failing check runs, at most twenty, for the job
     * page (#Q4369): nothing calls GitHub on read.
     */
    failingChecks: z
      .array(
        z.object({
          id: z.integer(),
          name: z.string().max(200),
          url: z.string().max(500).optional(),
        }),
      )
      .max(20)
      .optional(),
    /**
     * When the pull request last turned from a draft to ready for review,
     * as GitHub's delivery dated it (#Q5221): a job's draft a member marks
     * ready after its job ended is the lander's whatever that job's end.
     */
    readyAt: z.string().optional(),
    mergedAt: z.string().optional(),
    closedAt: z.string().optional(),
    githubUpdatedAt: z.string().optional(),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
  }),
  indexes: [
    // PR rows outlive a repository switch, so the key is the forge's, never
    // the project's (#E208 review, item 6).
    {
      columns: ["codeProvider", "baseUrl", "repositoryId", "number"],
      unique: true,
    },
    { columns: ["projectId", "state"] },
    { columns: ["projectId", "headRef"] },
  ],
});

export type PullRequestRow = Infer<typeof pullRequests.schema>;
