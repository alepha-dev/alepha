import { hosts } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

/**
 * A DNS record Lore wrote for a host's front door (#E200): the CNAME that
 * sends a hostname to the host's tunnel, in the zone that holds it.
 *
 * Lore removes only what it wrote, by the record id kept here, never by a
 * name it computed: turning the front door off or deleting the host walks
 * these rows. `previous` is the record the hostname had before Lore took it
 * over (an adopted domain), written back when Lore lets it go, so a domain
 * is never left pointing nowhere.
 */
export const frontDoorDnsRecords = $entity({
  name: "front_door_dns_records",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    hostId: db.ref(z.uuid(), () => hosts.cols.id, { onDelete: "cascade" }),
    hostname: z.string().min(1).max(253),
    zoneId: z.string().min(1).max(64),
    recordId: z.string().min(1).max(64),
    /**
     * What the hostname had before Lore wrote its CNAME, restored on
     * release (#Q4873). Absent for a hostname that had nothing.
     */
    previous: z
      .object({
        /**
         * Every record the name had (an A and an AAAA, say).
         */
        records: z
          .array(
            z.object({
              type: z.string().max(10),
              content: z.string().max(1024),
              proxied: z.boolean().optional(),
              ttl: z.integer().optional(),
            }),
          )
          .max(10),
        /**
         * The Worker custom domain bound to the name (#Q4873): Cloudflare
         * removes its record with the binding, and release binds it again.
         */
        worker: z
          .object({
            service: z.string().max(255),
            environment: z.string().max(255).optional(),
          })
          .optional(),
      })
      .optional(),
  }),
  indexes: [{ columns: ["hostId", "hostname"], unique: true }],
});

export type FrontDoorDnsRecord = Infer<typeof frontDoorDnsRecords.schema>;
