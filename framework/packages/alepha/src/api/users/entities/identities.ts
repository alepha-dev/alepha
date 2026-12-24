import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { users } from "./users.ts";

export const identities = $entity({
  name: "identities",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    version: db.version(),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    userId: db.ref(z.uuid(), () => users.cols.id),
    password: z.text().meta({ secret: true }).optional(),
    provider: z.text(),
    providerUserId: z.text().optional(),
    // The encrypted TOTP secret and the recovery codes' hashes, for one.
    providerData: z.json().meta({ secret: true }).optional(),
  }),
  indexes: [
    "userId",
    "provider",
    { columns: ["userId", "provider"] },
    { columns: ["provider", "providerUserId"], unique: true },
  ],
});

export type IdentityEntity = Infer<typeof identities.schema>;
