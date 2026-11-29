import { $inject, z } from "alepha";
import { $repository } from "alepha/orm";
import { $route, NotFoundError } from "alepha/server";

import { personas } from "../entities/personas.ts";
import { PersonaSnapshotService } from "../services/PersonaSnapshotService.ts";
import { RequirementsBuckets } from "../services/RequirementsBuckets.ts";

/**
 * A persona's picture, public (#Q4605, review question 3, answer A): what a
 * public demo copy's login cards load, from the visitor's browser, so the
 * app's server never calls Lore.
 *
 * Content-hashed (`avatarHash`) and cached for a year: a new picture is a
 * new URL, so a redeploy picks it up and an old URL is never stale. Readable
 * without a session only while the persona is bound to a copy in `public`
 * mode; any other picture answers 404 here, whatever its hash.
 */
export class PersonaAvatarController {
  protected readonly personas = $repository(personas);
  protected readonly buckets = $inject(RequirementsBuckets);
  protected readonly snapshots = $inject(PersonaSnapshotService);

  public readonly avatar = $route({
    method: "GET",
    path: `${PersonaSnapshotService.AVATAR_PATH}/:hash`,
    silent: true,
    schema: {
      params: z.object({ hash: z.text() }),
      response: z.file(),
    },
    handler: async ({ params, reply }) => {
      if (!/^[0-9a-f]{16}$/.test(params.hash)) {
        throw new NotFoundError("Not found");
      }
      // Two personas, in any projects, may carry the same picture: the one
      // bound to a public copy answers, whichever comes first.
      const holders = await this.personas.findMany({
        where: { avatarHash: { eq: params.hash } },
        limit: 20,
      });
      let persona: (typeof holders)[number] | undefined;
      for (const holder of holders) {
        if (holder.avatarFileId && (await this.snapshots.isPublic(holder))) {
          persona = holder;
          break;
        }
      }
      if (!persona?.avatarFileId) {
        throw new NotFoundError("Not found");
      }
      reply.setHeader("cache-control", "public, max-age=31536000, immutable");
      return await this.buckets.avatars.download(persona.avatarFileId);
    },
  });
}
