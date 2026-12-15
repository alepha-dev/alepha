import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import {
  GITHUB_BASE_URL,
  codeProviderSchema,
} from "../schemas/codeProviderSchema.ts";
import { accounts } from "./accounts.ts";
import { projects } from "./projects.ts";
import { users } from "./users.ts";

/**
 * Why a project's repository stopped being connected (#Q4362).
 */
export const PROJECT_REPOSITORY_DISCONNECT_REASONS = [
  "member",
  "uninstalled",
  "suspended",
  "removed",
  "unlent",
  "revoked",
] as const;

/**
 * The repository a project is connected to (#Q4362, epic #E177), on GitHub
 * or GitLab (#E208).
 *
 * **One project, one repository; one repository in at most one project**:
 * unique on `projectId` and on `(codeProvider, baseUrl, repositoryId)`, so a
 * webhook never has to guess which project `#Q12` belongs to. The forge's
 * numeric repository id is the identity, within its forge: a GitLab project
 * and a GitHub repository may share a number, so every lookup by
 * `repositoryId` also names the forge. A rename or a transfer changes `owner`
 * and `name` and breaks nothing, and the names a record was made under stay
 * matchable through `formerNames` (#Q4367).
 *
 * - `codeAccountId` is the `code` account the repository is reached through
 *   (#E206's accounts): a GitHub App installation or a GitLab token. Null on
 *   a row written before its account existed.
 * - `installationId` is GitHub's only; a GitLab row has none.
 * - `owner` is the namespace (`org/dept/team` on GitLab), `name` the last
 *   segment, and `fullPath` both, as the forge spells it.
 * - `hookId` and `webhookSecretHash` route and authenticate a GitLab
 *   webhook (`/api/code/webhooks/gitlab/:hookId`): the secret is shown once,
 *   only its SHA-256 is kept.
 *
 * A row outlives its disconnection (`disconnectedAt`, `disconnectReason`) so
 * settings can say why; connecting again replaces it. A disconnected row of
 * another project never blocks a connect: the connect deletes it first.
 */
export const projectRepositories = $entity({
  name: "project_repositories",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    installationId: z.integer().optional(),
    codeAccountId: db.ref(z.uuid().optional(), () => accounts.cols.id, {
      onDelete: "set null",
    }),
    codeProvider: db.default(
      codeProviderSchema.meta({ mode: "text" }),
      "github",
    ),
    /**
     * The forge's root, without a trailing slash: `https://github.com`,
     * `https://gitlab.com` or a self-hosted GitLab.
     */
    baseUrl: db.default(z.string().min(1).max(255), GITHUB_BASE_URL),
    repositoryId: z.integer(),
    owner: z.string().min(1).max(500),
    name: z.string().min(1).max(255),
    fullPath: z.string().min(1).max(1000),
    defaultBranch: z.string().min(1).max(255),
    /**
     * Earlier `owner/name` of the repository, newest first, at most ten: a
     * pull request recorded before a rename still matches its row.
     */
    formerNames: z.array(z.string().max(1000)).max(10).optional(),
    connectedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    /**
     * The GitHub user the install callback's user token named: not required
     * to be the member's linked sign-in (an organization admin may install
     * for a member), recorded for the trail.
     */
    connectedByGithubId: z.integer().optional(),
    connectedAt: z.string(),
    /**
     * A GitLab webhook's route key and the SHA-256 of its secret (#Q4971).
     */
    hookId: z.string().max(64).optional(),
    webhookSecretHash: z.string().max(128).optional(),
    disconnectedAt: z.string().optional(),
    disconnectReason: z
      .enum(PROJECT_REPOSITORY_DISCONNECT_REASONS)
      .meta({ mode: "text" })
      .optional(),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
  }),
  indexes: [
    { columns: ["projectId"], unique: true },
    { columns: ["codeProvider", "baseUrl", "repositoryId"], unique: true },
    { columns: ["installationId"] },
    { columns: ["codeAccountId"] },
    { columns: ["hookId"], unique: true },
  ],
});

export type ProjectRepository = Infer<typeof projectRepositories.schema>;

/**
 * A repository's identity on its forge (#E208): its numeric id alone is not
 * one. A connection and a pull request row both carry it.
 */
export type RepositoryKey = Pick<
  ProjectRepository,
  "codeProvider" | "baseUrl" | "repositoryId"
>;
