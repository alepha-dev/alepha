import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { ciSecretNameSchema } from "../schemas/ciSecretNameSchema.ts";

/**
 * An encrypted project-level CI secret (#E231, #Q5506), sealed via
 * `CredentialSealService.CI_SECRETS_PURPOSE`. Injected exclusively into
 * `kind: "ci"` specs at Bay pull time and excluded from project merges.
 */
export const codeCiSecrets = $entity({
  name: "code_ci_secrets",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    name: ciSecretNameSchema,
    sealedValue: z.string().min(1),
    keyVersion: db.default(z.integer(), 1),
    protectedOnly: db.default(z.boolean(), true),
    updatedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
  }),
  indexes: [{ columns: ["projectId", "name"], unique: true }],
});

export type CodeCiSecretRow = Infer<typeof codeCiSecrets.schema>;
