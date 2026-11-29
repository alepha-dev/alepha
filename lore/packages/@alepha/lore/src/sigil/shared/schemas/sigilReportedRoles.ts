import { type Infer, z } from "alepha";

/**
 * The bounds on a reported role list, applied by
 * {@link sigilNormalizeReportedRoles} at both ends.
 */
export const SIGIL_REPORTED_ROLES_CAPS = {
  realms: 10,
  rolesPerRealm: 100,
  name: 64,
  description: 200,
} as const;

/**
 * The roles an app declares, realm by realm, as it reports them.
 *
 * Read from `SecurityProvider.getRealms()` and `getRoles(realm)` by the
 * reporter: a realm the app never declared is never invented, and an app with
 * no realm reports none. On the sink it feeds a picker and a flag (which
 * persona names a role this copy really runs), never an authorization
 * decision: like the rest of the reported config, it is a claim.
 *
 * Unbounded here on purpose. The bounds are applied by the normalizer, which
 * drops an over-cap or malformed list ALONE: a sink that validated the bounds
 * in the wire schema would refuse a whole batch, trackers and errors included,
 * over a role description one character too long.
 */
export const sigilReportedRoles = z.array(
  z.object({
    /**
     * The realm's name, as `$realm` declares it.
     */
    realm: z.string(),
    roles: z.array(
      z.object({
        name: z.string(),
        description: z.string().optional(),
      }),
    ),
  }),
);

export type SigilReportedRoles = Infer<typeof sigilReportedRoles>;

/**
 * Bounds an untrusted role list, or drops it.
 *
 * `undefined` for anything malformed or over a cap, which the caller keeps
 * apart from the rest of the config: an older client sends no `roles`, and a
 * malformed one is treated the same way, as "this copy has not told us" rather
 * than as "no roles". An empty array is a real answer (an app with no realm).
 */
export const sigilNormalizeReportedRoles = (
  value: unknown,
): SigilReportedRoles | undefined => {
  const caps = SIGIL_REPORTED_ROLES_CAPS;
  if (!Array.isArray(value) || value.length > caps.realms) return undefined;

  const realms: SigilReportedRoles = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return undefined;
    }
    const { realm, roles } = entry as Record<string, unknown>;
    if (
      typeof realm !== "string" ||
      !realm ||
      realm.length > caps.name ||
      seen.has(realm) ||
      !Array.isArray(roles) ||
      roles.length > caps.rolesPerRealm
    ) {
      return undefined;
    }
    seen.add(realm);

    const out: SigilReportedRoles[number]["roles"] = [];
    for (const role of roles) {
      if (!role || typeof role !== "object" || Array.isArray(role)) {
        return undefined;
      }
      const { name, description } = role as Record<string, unknown>;
      if (typeof name !== "string" || !name || name.length > caps.name) {
        return undefined;
      }
      if (
        description !== undefined &&
        (typeof description !== "string" ||
          description.length > caps.description)
      ) {
        return undefined;
      }
      out.push(description ? { name, description } : { name });
    }
    realms.push({ realm, roles: out });
  }
  return realms;
};
