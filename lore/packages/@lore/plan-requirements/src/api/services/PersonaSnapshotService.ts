import type { LorePersona } from "@alepha/lore/personas";
import { projects } from "@lore/core/schemas";
import { AppPersonaModeService, AppSecretService } from "@lore/ship/api";
import { appInstances } from "@lore/ship/schemas";
import { $hook, $inject, Alepha, type Infer } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { type Persona, personas } from "../entities/personas.ts";
import { PersonaEmail } from "../schemas/PersonaEmail.ts";

type AppInstance = Infer<typeof appInstances.schema>;

/**
 * `LORE_PERSONAS`, the snapshot a public demo copy shows as login cards
 * (#Q4605): built at each deploy of a copy in `public` mode from the
 * personas bound to it (`environmentApp` / `environmentEnv`), and written as
 * a Lore-managed row of its secret set, so the Cloudflare deploy and a Bay
 * machine's pull carry it with no per-host code. In any other mode the row
 * is removed.
 *
 * Card and sign-in fields only: never who the persona is, its goals or its
 * frustrations, and never image bytes; the avatar is a public,
 * content-hashed URL on Lore.
 *
 * ⚠️ Bounded, never truncated: every value of the set is at most
 * `AppSecretService.MAX_VALUE_LENGTH` characters (the set is uploaded as
 * Cloudflare `secret_text` bindings). A snapshot over it refuses the deploy,
 * naming how many personas are bound and how many fit: a truncated persona
 * list is a different demo.
 */
export class PersonaSnapshotService {
  protected readonly alepha = $inject(Alepha);
  protected readonly personas = $repository(personas);
  protected readonly projects = $repository(projects);
  protected readonly copies = $repository(appInstances);
  protected readonly secrets = $inject(AppSecretService);

  /**
   * The path of a persona's public picture under Lore's own address.
   */
  public static readonly AVATAR_PATH = "/public/persona-avatars";

  protected readonly onDeploy = $hook({
    on: "ship:deploy:queue:before",
    handler: async ({ instance }) => {
      await this.sync(instance);
    },
  });

  /**
   * Write or remove the copy's snapshot row, as its mode says.
   */
  public async sync(instance: AppInstance): Promise<void> {
    if (AppPersonaModeService.modeOf(instance) !== "public") {
      await this.secrets.removeManaged(
        instance.id,
        AppPersonaModeService.SNAPSHOT,
      );
      return;
    }
    await this.secrets.setManaged({
      instanceId: instance.id,
      key: AppPersonaModeService.SNAPSHOT,
      value: await this.build(instance),
    });
  }

  /**
   * The snapshot as JSON, or a refusal when it is over the cap.
   */
  public async build(instance: AppInstance): Promise<string> {
    const rows = await this.bound(instance);
    const project = await this.projects.findById(instance.projectId);
    const slug = project?.slug || `project-${instance.projectId}`;
    const entries = rows.map((row) => this.toLorePersona(row, slug));
    const json = (list: LorePersona[]) =>
      JSON.stringify({ v: 1, personas: list });
    const value = json(entries);
    const cap = AppSecretService.MAX_VALUE_LENGTH;
    if (value.length > cap) {
      let fit = 0;
      while (
        fit < entries.length &&
        json(entries.slice(0, fit + 1)).length <= cap
      ) {
        fit++;
      }
      throw new BadRequestError(
        `${entries.length} personas are bound to ${instance.app}/${instance.env} and their login cards take ${value.length} characters; the copy's environment carries at most ${cap} in one value, which is ${fit} of them. Bind fewer personas to this copy, or shorten their attributes. Lore does not truncate the list: a shorter one is a different demo.`,
      );
    }
    return value;
  }

  /**
   * The personas bound to a copy, by number.
   */
  public async bound(instance: AppInstance): Promise<Persona[]> {
    return await this.personas.findMany({
      where: {
        projectId: { eq: instance.projectId },
        environmentApp: { eq: instance.app },
        environmentEnv: { eq: instance.env },
      },
      orderBy: [{ column: "number", direction: "asc" }],
    });
  }

  /**
   * Whether a persona is bound to a copy of its project in `public` mode:
   * the one case its picture is served without a session.
   */
  public async isPublic(persona: Persona): Promise<boolean> {
    if (!persona.environmentApp || !persona.environmentEnv) return false;
    const [copy] = await this.copies.findMany({
      where: {
        projectId: { eq: persona.projectId },
        app: { eq: persona.environmentApp },
        env: { eq: persona.environmentEnv },
      },
      limit: 1,
    });
    return !!copy && AppPersonaModeService.modeOf(copy) === "public";
  }

  /**
   * A persona as a card and a sign-in need it.
   */
  public toLorePersona(row: Persona, projectSlug: string): LorePersona {
    const base = String(this.alepha.env.PUBLIC_URL ?? "").replace(/\/+$/, "");
    return {
      id: String(row.id),
      number: row.number,
      name: row.name,
      ...(row.role ? { title: row.role } : {}),
      email: PersonaEmail.of(row, projectSlug),
      ...(row.realm ? { realm: row.realm } : {}),
      ...(row.alephaRole ? { role: row.alephaRole } : {}),
      ...(row.attributes && Object.keys(row.attributes).length
        ? { attributes: row.attributes }
        : {}),
      ...(row.avatarHash
        ? {
            avatar: `${base}${PersonaSnapshotService.AVATAR_PATH}/${row.avatarHash}`,
          }
        : {}),
    };
  }
}
