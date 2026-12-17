import { LORE_PERSONA_PATH, PersonaTicketCodec } from "@alepha/lore/personas";
import { auditActor, auditScope } from "@lore/core/api";
import { projects } from "@lore/core/schemas";
import { AppPersonaModeService, AppSecretService } from "@lore/ship/api";
import { appInstances, appSecrets, deployments } from "@lore/ship/schemas";
import { $inject, type Infer } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, NotFoundError } from "alepha/server";

import type { Persona } from "../entities/personas.ts";
import { personaTickets } from "../entities/personaTickets.ts";
import { PersonaSnapshotService } from "./PersonaSnapshotService.ts";
import { PlanRequirementsAudits } from "./PlanRequirementsAudits.ts";

/**
 * Mints persona sign-in tickets (#Q4599): signed with the copy's
 * `LORE_PERSONA_KEY`, about 60 seconds, single use, carrying the persona
 * itself and where to land. Open as, `lore persona signin`, the MCP tool
 * `persona_signin_url` and the Playwright fixture all come here.
 *
 * Refused, saying why:
 * - when the copy's mode is `off`;
 * - when its live deployment did not ship with a mode (the key is not on
 *   the copy yet: Lore redeploys it on its own about a minute after the
 *   change, and a copy never deployed gets it with its first deploy);
 * - on a `production` copy whose owner did not confirm the mode.
 *
 * Every ticket is recorded (persona, copy, caller, `jti`) and audited, so it
 * shows in the project's activity; the ticket itself is never stored or
 * logged, and the answer carries `Cache-Control: no-store`.
 */
export class PersonaTicketService {
  protected readonly copies = $repository(appInstances);
  protected readonly deployments = $repository(deployments);
  protected readonly projects = $repository(projects);
  protected readonly tickets = $repository(personaTickets);
  protected readonly secretRows = $repository(appSecrets);
  protected readonly secrets = $inject(AppSecretService);
  protected readonly snapshots = $inject(PersonaSnapshotService);
  protected readonly codec = $inject(PersonaTicketCodec);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly audits = $inject(PlanRequirementsAudits);

  /**
   * Whether a persona's copy can take a ticket now, and why not.
   */
  public async readiness(
    projectId: number,
    app: string | undefined,
    env: string | undefined,
  ): Promise<
    | { ready: true; copy: Infer<typeof appInstances.schema> }
    | {
        ready: false;
        reason: "no_copy" | "no_url" | "off" | "not_deployed" | "production";
        message: string;
      }
  > {
    if (!app || !env) {
      return {
        ready: false,
        reason: "no_copy",
        message: "This persona names no app copy: set its app and environment.",
      };
    }
    const [copy] = await this.copies.findMany({
      where: {
        projectId: { eq: projectId },
        app: { eq: app },
        env: { eq: env },
      },
      limit: 1,
    });
    if (!copy) {
      return {
        ready: false,
        reason: "no_copy",
        message: `This project has no app copy ${app}/${env}.`,
      };
    }
    if (AppPersonaModeService.modeOf(copy) === "off") {
      return {
        ready: false,
        reason: "off",
        message: `Persona sign-in is off on ${app}/${env}: turn it on on the copy's Settings tab (Persona sign-in), then deploy it.`,
      };
    }
    if (
      AppPersonaModeService.needsConfirmation(copy) &&
      !copy.personaModeConfirmed
    ) {
      return {
        ready: false,
        reason: "production",
        message: `${app}/${env} is a production copy whose persona sign-in was not confirmed.`,
      };
    }
    const [live] = await this.deployments.findMany({
      where: { instanceId: { eq: copy.id }, status: { eq: "succeeded" } },
      orderBy: [{ column: "createdAt", direction: "desc" }],
      limit: 1,
    });
    if (!live?.personaMode || live.personaMode === "off") {
      return {
        ready: false,
        reason: "not_deployed",
        message: `${app}/${env} has not been deployed since persona sign-in was turned on, so it does not hold its key yet. A copy that has deployed is redeployed on its own about a minute after the change (its Settings tab says why if that was blocked, and offers Try again); one never deployed gets it with its first deploy.`,
      };
    }
    // A key minted after that deploy (the mode turned off and on again) is
    // one the copy does not hold yet: a ticket signed with it would 404.
    const [key] = await this.secretRows.findMany({
      where: {
        instanceId: { eq: copy.id },
        key: { eq: AppPersonaModeService.KEY },
      },
      columns: ["id", "updatedAt"],
      limit: 1,
    });
    if (!key || key.updatedAt > live.createdAt) {
      return {
        ready: false,
        reason: "not_deployed",
        message: `${app}/${env} has not been deployed since its persona key was renewed, so it does not hold it yet. A copy that has deployed is redeployed on its own about a minute after the change (its Settings tab says why if that was blocked, and offers Try again); one never deployed gets it with its first deploy.`,
      };
    }
    if (!copy.url) {
      return {
        ready: false,
        reason: "no_url",
        message: `${app}/${env} has no address yet: pin one on its Settings tab.`,
      };
    }
    return { ready: true, copy };
  }

  /**
   * A ticket URL for `persona` on its copy (or the one named).
   */
  public async mint(input: {
    persona: Persona;
    app?: string;
    env?: string;
    redirect?: string;
    caller?: UserAccountToken;
  }): Promise<{ url: string; expiresAt: string; app: string; env: string }> {
    const app = input.app ?? input.persona.environmentApp;
    const env = input.env ?? input.persona.environmentEnv;
    const ready = await this.readiness(input.persona.projectId, app, env);
    if (!ready.ready) {
      throw ready.reason === "no_copy"
        ? new NotFoundError(ready.message)
        : new BadRequestError(ready.message);
    }
    const copy = ready.copy;
    const key = await this.secrets.openManaged(
      copy.id,
      AppPersonaModeService.KEY,
    );
    if (!key) {
      throw new BadRequestError(
        `${copy.app}/${copy.env} holds no persona key: turn persona sign-in off and on again, then deploy it.`,
      );
    }

    const project = await this.projects.findById(input.persona.projectId);
    const slug = project?.slug || `project-${input.persona.projectId}`;
    const now = Math.floor(this.dateTime.nowMillis() / 1000);
    const exp = now + PersonaTicketCodec.TTL_SECONDS;
    const jti = crypto.randomUUID();
    const token = await this.codec.sign(
      {
        v: 1,
        aud: await this.codec.audienceOf(key),
        jti,
        iat: now,
        exp,
        ...(input.redirect ? { redirect: input.redirect } : {}),
        persona: this.snapshots.toLorePersona(input.persona, slug),
      },
      key,
    );
    const expiresAt = new Date(exp * 1000).toISOString();

    await this.tickets.create({
      projectId: input.persona.projectId,
      personaId: input.persona.id,
      instanceId: copy.id,
      callerId: input.caller?.id,
      jti,
      expiresAt,
    });
    await this.audits.persona.logSuccess("signin", {
      ...auditActor(input.caller),
      ...auditScope(input.persona.projectId),
      resourceType: "persona",
      resourceId: String(input.persona.number),
      description: `${input.persona.name} on ${copy.app}/${copy.env}`,
    });

    const base = (copy.url ?? "").replace(/\/+$/, "");
    return {
      url: `${base}${LORE_PERSONA_PATH}?ticket=${encodeURIComponent(token)}`,
      expiresAt,
      app: copy.app,
      env: copy.env,
    };
  }
}
