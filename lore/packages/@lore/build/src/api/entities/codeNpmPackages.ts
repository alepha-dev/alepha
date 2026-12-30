import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

/**
 * What npm says of a package (#E270), one row per name, shared by every
 * project: the nightly check asks once however many repositories use it.
 *
 * ⚠️ It says nothing of who uses the package, and must not: it is read for
 * any project that has the name in its own lockfile.
 */
export const codeNpmPackages = $entity({
  name: "code_npm_packages",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    name: z.string().min(1).max(214),
    /**
     * `missing`: npm answered 404, so the package is private or gone.
     */
    status: z.enum(["ok", "missing"]).meta({ mode: "text" }),
    /**
     * The `latest` dist-tag.
     */
    latest: z.string().max(128).optional(),
    /**
     * The source repository (`owner/name`), what a family of packages
     * shares.
     */
    repository: z.string().max(200).optional(),
    /**
     * Every stable version still published, with its date.
     */
    releases: z.array(z.object({ version: z.string(), at: z.string() })),
    etag: z.string().max(200).optional(),
    /**
     * When npm was last asked, whatever changed.
     */
    checkedAt: z.datetime(),
    /**
     * When a check last needed the package: a row nobody needs is deleted.
     */
    usedAt: z.datetime(),
  }),
  indexes: [{ columns: ["name"], unique: true }, { columns: ["usedAt"] }],
});

export type CodeNpmPackageRow = Infer<typeof codeNpmPackages.schema>;
