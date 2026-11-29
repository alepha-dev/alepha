import { appInstances, sigils } from "@lore/ship/schemas";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import type { Persona } from "../entities/personas.ts";
import type { PersonaRoleChoices } from "../schemas/personaRoleChoicesSchema.ts";

/**
 * What a persona's Alepha role is checked against (#Q4598): the roles its app
 * copy reported through its sigil, realm by realm (#Q4594).
 *
 * A claim, used for a picker and a flag only: a role here never authorizes
 * anything, in Lore or in the app.
 *
 * - A copy that has not reported (an older app, nobody visited it since its
 *   deploy, no sigil) answers `reported: false`, and the role stays free
 *   text: nothing is refused, nothing is flagged.
 * - A copy that reported refuses, on create and update, a role or a realm it
 *   does not run, and flags an existing persona whose role it no longer runs
 *   (a free-text value written before this, a sentence naming several roles,
 *   a role removed since).
 */
export class PersonaRoleService {
  protected readonly copies = $repository(appInstances);
  protected readonly sigils = $repository(sigils);

  /**
   * The roles the persona's copy runs, or `reported: false`.
   */
  public async choices(
    projectId: number,
    app: string | undefined,
    env: string | undefined,
  ): Promise<PersonaRoleChoices> {
    if (!app || !env) return { reported: false, realms: [] };
    const [copy] = await this.copies.findMany({
      where: {
        projectId: { eq: projectId },
        app: { eq: app },
        env: { eq: env },
      },
      limit: 1,
    });
    if (!copy?.sigilId) return { reported: false, realms: [] };
    const sigil = await this.sigils.findById(copy.sigilId);
    const roles = sigil?.reportedConfig?.roles;
    if (!roles) return { reported: false, realms: [] };
    return {
      reported: true,
      realms: roles
        .filter((it) => !!it.realm)
        .map((it) => ({
          realm: it.realm as string,
          roles: (it.roles ?? [])
            .filter((role) => !!role.name)
            .map((role) => ({
              name: role.name as string,
              ...(role.description ? { description: role.description } : {}),
            })),
        })),
    };
  }

  /**
   * Why this persona's role does not match its copy, or `undefined` when it
   * does or when there is nothing to compare with.
   */
  public problem(
    persona: Pick<Persona, "alephaRole" | "realm">,
    choices: PersonaRoleChoices,
  ): "role" | "realm" | undefined {
    if (!choices.reported) return undefined;
    if (
      persona.realm &&
      !choices.realms.some((it) => it.realm === persona.realm)
    ) {
      return "realm";
    }
    if (!persona.alephaRole) return undefined;
    const realms = persona.realm
      ? choices.realms.filter((it) => it.realm === persona.realm)
      : choices.realms;
    const known = realms.some((realm) =>
      realm.roles.some((role) => role.name === persona.alephaRole),
    );
    return known ? undefined : "role";
  }

  /**
   * Refuses a role or a realm the copy reported it does not run.
   */
  public async assert(
    projectId: number,
    persona: Pick<
      Persona,
      "alephaRole" | "realm" | "environmentApp" | "environmentEnv"
    >,
  ): Promise<void> {
    const choices = await this.choices(
      projectId,
      persona.environmentApp,
      persona.environmentEnv,
    );
    const problem = this.problem(persona, choices);
    if (!problem) return;
    const copy = `${persona.environmentApp}/${persona.environmentEnv}`;
    const known =
      problem === "realm"
        ? choices.realms.map((it) => it.realm)
        : choices.realms
            .filter((it) => !persona.realm || it.realm === persona.realm)
            .flatMap((it) => it.roles.map((role) => role.name));
    throw new BadRequestError(
      problem === "realm"
        ? `${copy} reports no realm '${persona.realm}'. It reports: ${known.join(", ") || "none"}.`
        : `${copy} reports no role '${persona.alephaRole}'${persona.realm ? ` in realm '${persona.realm}'` : ""}. It reports: ${known.join(", ") || "none"}.`,
    );
  }

  /**
   * The personas of `rows` whose role their copy does not report, for the
   * coverage gaps. One read of choices per copy.
   */
  public async unknown(
    projectId: number,
    rows: Persona[],
  ): Promise<Array<{ number: number; name: string; alephaRole?: string }>> {
    const cache = new Map<string, PersonaRoleChoices>();
    const out: Array<{ number: number; name: string; alephaRole?: string }> =
      [];
    for (const row of rows) {
      const key = `${row.environmentApp ?? ""}/${row.environmentEnv ?? ""}`;
      let choices = cache.get(key);
      if (!choices) {
        choices = await this.choices(
          projectId,
          row.environmentApp,
          row.environmentEnv,
        );
        cache.set(key, choices);
      }
      if (this.problem(row, choices)) {
        out.push({
          number: row.number,
          name: row.name,
          ...(row.alephaRole ? { alephaRole: row.alephaRole } : {}),
        });
      }
    }
    return out;
  }
}
