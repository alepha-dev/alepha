import type { LorePersona } from "@alepha/lore/personas";
import { projects } from "@lore/core/schemas";
import {
  AppPersonaModeService,
  AppRedeployService,
  AppSecretService,
} from "@lore/ship/api";
import { appInstances } from "@lore/ship/schemas";
import { $hook, $inject, Alepha, type Infer } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { type Persona, personas } from "../entities/personas.ts";
import { PersonaEmail } from "../schemas/PersonaEmail.ts";
import { PersonaRoleService } from "./PersonaRoleService.ts";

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
  protected readonly redeploys = $inject(AppRedeployService);
  protected readonly roles = $inject(PersonaRoleService);

  /**
   * The path of a persona's public picture under Lore's own address.
   */
  public static readonly AVATAR_PATH = "/public/persona-avatars";

  protected readonly onDeploy = $hook({
    on: "ship:deploy:queue:before",
    handler: async ({ instance, redeploy }) => {
      await this.sync(instance, { checkRoles: redeploy === true });
    },
  });

  /**
   * Write or remove the copy's snapshot row, as its mode says.
   */
  public async sync(
    instance: AppInstance,
    options: { checkRoles?: boolean } = {},
  ): Promise<void> {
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
      value: await this.build(instance, options),
    });
  }

  /**
   * Personas changed (#Q4603): every copy they were or are bound to that
   * shows cards (`public` mode) owes a redeploy, to carry the new snapshot.
   * A copy in `agents` mode needs none: a ticket carries the persona as it
   * is now.
   */
  public async personasChanged(
    projectId: number,
    bindings: Array<Pick<Persona, "environmentApp" | "environmentEnv">>,
  ): Promise<void> {
    const seen = new Set<string>();
    for (const persona of bindings) {
      const binding = {
        app: persona.environmentApp,
        env: persona.environmentEnv,
      };
      if (!binding.app || !binding.env) continue;
      const key = `${binding.app}/${binding.env}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const [copy] = await this.copies.findMany({
        where: {
          projectId: { eq: projectId },
          app: { eq: binding.app },
          env: { eq: binding.env },
        },
        limit: 1,
      });
      if (copy && AppPersonaModeService.modeOf(copy) === "public") {
        await this.redeploys.schedule(copy, "personas updated");
      }
    }
  }

  /**
   * The snapshot as JSON, or a refusal when it is over the cap.
   */
  public async build(
    instance: AppInstance,
    options: { checkRoles?: boolean } = {},
  ): Promise<string> {
    const rows = await this.bound(instance);
    // A persona whose role the copy does not run would sign in as nobody
    // the app knows (#Q4603): refused, naming it, rather than shipped.
    // Only on the redeploy Lore queues for a persona change: a person's or
    // CI's deploy of a build ships what the personas are, flagged in Lore.
    const choices = options.checkRoles
      ? await this.roles.choices(instance.projectId, instance.app, instance.env)
      : { reported: false, realms: [] };
    for (const row of rows) {
      const problem = this.roles.problem(row, choices);
      if (problem) {
        throw new BadRequestError(
          `Persona #A${row.number} ${row.name} has ${problem === "realm" ? `a realm (${row.realm})` : `a role (${row.alephaRole})`} ${instance.app}/${instance.env} does not report: pick one of the copy's on the persona.`,
        );
      }
    }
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
