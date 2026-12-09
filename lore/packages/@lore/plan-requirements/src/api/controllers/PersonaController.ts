import { $ownsProject, BestEffort, LoreAudits } from "@lore/core/api";
import { type Project, projects } from "@lore/core/schemas";
import { formatReference } from "@lore/core/web";
import { appInstances } from "@lore/ship/schemas";
import { $inject, z } from "alepha";
import { $repository, $sequence } from "alepha/orm";
import { OwnedResourceProvider, type UserAccountToken } from "alepha/security";
import {
  $action,
  BadRequestError,
  NotFoundError,
  okSchema,
} from "alepha/server";

import { type Persona, personas } from "../entities/personas.ts";
import { parseRefNumbers, type RefRow } from "../helpers/parseRefNumbers.ts";
import { PersonaEmail } from "../schemas/PersonaEmail.ts";
import {
  type PersonaInput,
  personaInputSchema,
} from "../schemas/personaInputSchema.ts";
import { personaKindSchema } from "../schemas/personaKindSchema.ts";
import {
  type PersonaResource,
  personaResourceSchema,
} from "../schemas/personaResourceSchema.ts";
import { personaRoleChoicesSchema } from "../schemas/personaRoleChoicesSchema.ts";
import { requirementsCommentResourceSchema } from "../schemas/requirementsCommentResourceSchema.ts";
import { PersonaRoleService } from "../services/PersonaRoleService.ts";
import { PersonaSnapshotService } from "../services/PersonaSnapshotService.ts";
import { PersonaTicketService } from "../services/PersonaTicketService.ts";
import { RequirementsBuckets } from "../services/RequirementsBuckets.ts";
import { RequirementsCommentService } from "../services/RequirementsCommentService.ts";

/**
 * Personas (#E153): list, read, create, update, delete and comment.
 *
 * Reads are open to `persona:read`, the Viewer rank included (answer 22);
 * writes need `persona:write` and Plan's `requirements` option, since a
 * disabled surface hides and never deletes.
 */
export class PersonaController {
  protected readonly personas = $repository(personas);
  protected readonly audits = $inject(LoreAudits);
  protected readonly owned = $inject(OwnedResourceProvider);
  protected readonly comments = $inject(RequirementsCommentService);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly roles = $inject(PersonaRoleService);
  protected readonly snapshots = $inject(PersonaSnapshotService);
  protected readonly tickets = $inject(PersonaTicketService);
  protected readonly buckets = $inject(RequirementsBuckets);
  protected readonly projects = $repository(projects);
  protected readonly copies = $repository(appInstances);

  /**
   * At most this many attributes on a persona (#Q4598).
   */
  public static readonly MAX_ATTRIBUTES = 20;

  /**
   * The per-project number. ⚠️ `$sequence` keys its counter on this
   * PROPERTY NAME: renaming it restarts every project's count.
   */
  protected personaNumber = $sequence();

  protected ownsProject = (requires: string) =>
    $ownsProject({ requires, param: "projectId" });

  protected ownsProjectForWrite = (requires: string) =>
    $ownsProject({
      requires,
      param: "projectId",
      capability: {
        key: "plan",
        option: "requirements",
        action: "write a persona",
      },
    });

  protected ownsPersonaForWrite = (requires: string) =>
    $ownsProject({
      requires,
      repository: () => this.personas,
      param: "id",
      capability: {
        key: "plan",
        option: "requirements",
        action: "write a persona",
      },
    });

  /**
   * One audit row, addressed by the persona's number, as its page is.
   */
  protected async log(
    action: string,
    persona: Pick<Persona, "number" | "name" | "projectId">,
    user: UserAccountToken | undefined,
  ): Promise<void> {
    await this.audits.persona.logSuccess(action, {
      ...this.audits.actor(user),
      ...this.audits.scope(persona.projectId),
      resourceType: "persona",
      resourceId: String(persona.number),
      description: persona.name,
    });
  }

  getPersonas = $action({
    method: "GET",
    path: "/getPersonas/:projectId",
    use: [this.ownsProject("persona:read")],
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({ kind: personaKindSchema.optional() }),
      response: z.array(personaResourceSchema),
    },
    handler: async ({ params, query }) =>
      await this.toResources(
        params.projectId,
        await this.personas.findMany({
          where: {
            projectId: { eq: params.projectId },
            ...(query.kind ? { kind: { eq: query.kind } } : {}),
          },
          orderBy: [{ column: "number", direction: "asc" }],
        }),
      ),
  });

  /**
   * The personas a document names, as `{ number, title }`, for the
   * wiki-link resolver and the `[[` picker. `numbers` (comma-separated)
   * reads those only; without it, every one of the project's personas. Two
   * columns, never the full resource: `getPersonas` answers with every profile field.
   */
  getPersonaRefs = $action({
    method: "GET",
    path: "/getPersonaRefs/:projectId",
    use: [this.ownsProject("persona:read")],
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({ numbers: z.string().optional() }),
      response: z.array(z.object({ number: z.integer(), title: z.string() })),
    },
    handler: async ({ params, query }): Promise<RefRow[]> => {
      const numbers = parseRefNumbers(query.numbers);
      if (numbers?.length === 0) return [];
      const rows = await this.personas.findMany({
        where: {
          projectId: { eq: params.projectId },
          ...(numbers ? { number: { inArray: numbers } } : {}),
        },
        columns: ["number", "name"],
        orderBy: [{ column: "number", direction: "asc" }],
      });
      return rows.map((r) => ({ number: r.number, title: r.name }));
    },
  });

  getPersonaByNumber = $action({
    method: "GET",
    path: "/getPersona/:projectId/:number",
    use: [this.ownsProject("persona:read")],
    schema: {
      params: z.object({ projectId: z.integer(), number: z.integer() }),
      response: personaResourceSchema,
    },
    handler: async ({ params }) =>
      (
        await this.toResources(params.projectId, [
          await this.byNumber(params.projectId, params.number),
        ])
      )[0],
  });

  /**
   * A sign-in URL for a persona on its app copy (#Q4599): a ticket valid
   * about 60 seconds, once. `persona:signin`, which every member holds; the
   * owner's gate is the copy's persona mode. Never logged, never cached.
   */
  signInAsPersona = $action({
    method: "POST",
    path: "/signInAsPersona/:projectId/:number",
    use: [this.ownsProject("persona:signin")],
    schema: {
      params: z.object({ projectId: z.integer(), number: z.integer() }),
      body: z.object({
        app: z.string().max(120).optional(),
        env: z.string().max(120).optional(),
        redirect: z.string().max(2048).optional(),
      }),
      response: z.object({
        url: z.text({ size: "long" }),
        expiresAt: z.datetime(),
        app: z.string(),
        env: z.string(),
      }),
    },
    handler: async ({ params, body, user, reply }) => {
      reply.setHeader("cache-control", "no-store");
      const persona = await this.byNumber(params.projectId, params.number);
      return await this.tickets.mint({
        persona,
        app: body.app,
        env: body.env,
        redirect: body.redirect,
        caller: user,
      });
    },
  });

  /**
   * The roles a persona on this copy may play (#Q4598): what the copy
   * reported through its sigil, realm by realm, or `reported: false`.
   */
  getPersonaRoleChoices = $action({
    method: "GET",
    path: "/getPersonaRoleChoices/:projectId",
    use: [this.ownsProject("persona:read")],
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        app: z.string().max(120).optional(),
        env: z.string().max(120).optional(),
      }),
      response: personaRoleChoicesSchema,
    },
    handler: async ({ params, query }) =>
      await this.roles.choices(params.projectId, query.app, query.env),
  });

  createPersona = $action({
    method: "POST",
    path: "/createPersona/:projectId",
    use: [this.ownsProjectForWrite("persona:write")],
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: personaInputSchema.required({ name: true }),
      response: personaResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const input = this.clean(body);
      await this.roles.assert(params.projectId, input);
      const number = await this.personaNumber.next(String(params.projectId));
      const persona = await this.personas.create({
        ...input,
        name: body.name,
        projectId: params.projectId,
        number,
      });
      await this.log("create", persona, user);
      await this.snapshots.personasChanged(params.projectId, [persona]);
      return (await this.toResources(params.projectId, [persona]))[0];
    },
  });

  updatePersona = $action({
    method: "POST",
    path: "/updatePersona/:id",
    use: [this.ownsPersonaForWrite("persona:write")],
    schema: {
      params: z.object({ id: z.integer() }),
      body: personaInputSchema,
      response: personaResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const before = this.owned.get<Persona>();
      const input = this.clean(body);
      // Checked as it will be stored: an update naming only the copy is
      // checked against the role it already has.
      await this.roles.assert(before.projectId, { ...before, ...input });
      const persona = await this.personas.updateById(params.id, input);
      await this.log("update", persona, user);
      // Its old copy and its new one, when it moved.
      await this.snapshots.personasChanged(persona.projectId, [
        before,
        persona,
      ]);
      return (await this.toResources(persona.projectId, [persona]))[0];
    },
  });

  /**
   * Upload a persona's picture (#Q4598): an image of at most 2 MB, stored in
   * the `persona-avatars` bucket, with a short hash of its bytes that names
   * its public URL on a public demo copy (#Q4605).
   */
  uploadPersonaAvatar = $action({
    method: "POST",
    path: "/uploadPersonaAvatar/:id",
    use: [this.ownsPersonaForWrite("persona:write")],
    schema: {
      params: z.object({ id: z.integer() }),
      body: z.object({
        file: z.file({
          maxBytes: RequirementsBuckets.AVATAR_MAX_SIZE_MB * 1024 * 1024,
        }),
      }),
      response: personaResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const before = this.owned.get<Persona>();
      if (!/^image\/(png|jpeg|webp|gif)$/.test(body.file.type)) {
        throw new BadRequestError(
          "An avatar is a PNG, JPEG, WebP or GIF image.",
        );
      }
      const bytes = new Uint8Array(await body.file.arrayBuffer());
      const digest = new Uint8Array(
        await crypto.subtle.digest("SHA-256", bytes),
      );
      const hash = Array.from(digest.slice(0, 8), (it) =>
        it.toString(16).padStart(2, "0"),
      ).join("");
      const file = await this.buckets.avatars.upload(body.file, { user });
      const persona = await this.personas.updateById(params.id, {
        avatarFileId: file.id,
        avatarHash: hash,
      });
      if (before.avatarFileId) {
        await this.bestEffort.run("uploadPersonaAvatar: old file", () =>
          this.buckets.avatars.delete(before.avatarFileId as string),
        );
      }
      await this.log("update", persona, user);
      await this.snapshots.personasChanged(persona.projectId, [persona]);
      return (await this.toResources(persona.projectId, [persona]))[0];
    },
  });

  /**
   * Remove a persona's picture: its cards fall back to initials.
   */
  deletePersonaAvatar = $action({
    method: "POST",
    path: "/deletePersonaAvatar/:id",
    use: [this.ownsPersonaForWrite("persona:write")],
    schema: {
      params: z.object({ id: z.integer() }),
      response: personaResourceSchema,
    },
    handler: async ({ params, user }) => {
      const before = this.owned.get<Persona>();
      const persona = await this.personas.updateById(params.id, {
        avatarFileId: null,
        avatarHash: null,
      } as never);
      if (before.avatarFileId) {
        await this.bestEffort.run("deletePersonaAvatar: file", () =>
          this.buckets.avatars.delete(before.avatarFileId as string),
        );
      }
      await this.log("update", persona, user);
      await this.snapshots.personasChanged(persona.projectId, [persona]);
      return (await this.toResources(persona.projectId, [persona]))[0];
    },
  });

  /**
   * A soft delete, as quests and epics: the number is never reused, so a
   * `[[#A2]]` written before reads as a broken link rather than as somebody
   * else.
   */
  deletePersona = $action({
    method: "POST",
    path: "/deletePersona/:id",
    use: [this.ownsPersonaForWrite("persona:write")],
    schema: {
      params: z.object({ id: z.integer() }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      const persona = this.owned.get<Persona>();
      await this.personas.deleteById(params.id);
      await this.bestEffort.run("deletePersona: comments", () =>
        this.comments.deleteOf("persona", persona.id),
      );
      await this.log("delete", persona, user);
      await this.snapshots.personasChanged(persona.projectId, [persona]);
      return { ok: true };
    },
  });

  getPersonaComments = $action({
    method: "GET",
    path: "/getPersonaComments/:projectId/:number",
    use: [this.ownsProject("persona:read")],
    schema: {
      params: z.object({ projectId: z.integer(), number: z.integer() }),
      response: z.array(requirementsCommentResourceSchema),
    },
    handler: async ({ params }) => {
      const persona = await this.byNumber(params.projectId, params.number);
      return await this.comments.list("persona", persona.id);
    },
  });

  addPersonaComment = $action({
    method: "POST",
    path: "/addPersonaComment/:id",
    use: [this.ownsPersonaForWrite("persona:write")],
    schema: {
      params: z.object({ id: z.integer() }),
      body: z.object({
        body: z.string().min(1).meta({ size: "rich" }),
        /**
         * Set by the MCP tool: an agent wrote it, so a self-mention reaches
         * the key's owner, as on a quest comment.
         */
        agentClient: z.text().optional(),
        agent: z.boolean().optional(),
      }),
      response: requirementsCommentResourceSchema,
    },
    handler: async ({ body, user }) => {
      const persona = this.owned.get<Persona>();
      const project = this.owned.authority<Project>();
      const slug = project.slug || `project-${project.id}`;
      const comment = await this.comments.add({
        projectId: persona.projectId,
        subjectKind: "persona",
        subjectId: persona.id,
        body: body.body,
        user,
        subject: {
          projectId: persona.projectId,
          projectTitle: project.title,
          reference: formatReference("persona", persona.number),
          title: persona.name,
          href: `/${slug}/requirements/personas/${persona.number}`,
        },
        agent: body.agent ? { client: body.agentClient } : undefined,
      });
      await this.log("comment", persona, user);
      return comment;
    },
  });

  /**
   * The input as it is stored: blanks dropped, attributes bounded.
   */
  protected clean<T extends PersonaInput>(input: T): T {
    const attributes = input.attributes;
    if (
      attributes &&
      Object.keys(attributes).length > PersonaController.MAX_ATTRIBUTES
    ) {
      throw new BadRequestError(
        `A persona carries at most ${PersonaController.MAX_ATTRIBUTES} attributes: the snapshot a public demo copy carries has a size cap.`,
      );
    }
    for (const key of Object.keys(attributes ?? {})) {
      if (!key.trim()) {
        throw new BadRequestError("An attribute's name cannot be blank.");
      }
    }
    return {
      ...input,
      ...(input.realm === "" ? { realm: null } : {}),
      ...(input.alephaRole === "" ? { alephaRole: null } : {}),
    } as T;
  }

  /**
   * The rows as a reader sees them: whether each role matches its copy, and
   * the e-mail each signs in with. One read of choices per copy, never one
   * per persona.
   */
  public async toResources(
    projectId: number,
    rows: Persona[],
  ): Promise<PersonaResource[]> {
    const project = await this.projects.findById(projectId);
    const slug = project?.slug || `project-${projectId}`;
    const choices = new Map<
      string,
      Awaited<ReturnType<PersonaRoleService["choices"]>>
    >();
    const out: PersonaResource[] = [];
    const blockedBy = new Map<string, string>();
    for (const row of rows) {
      const key = `${row.environmentApp ?? ""}/${row.environmentEnv ?? ""}`;
      let found = choices.get(key);
      if (!found) {
        found = await this.roles.choices(
          projectId,
          row.environmentApp,
          row.environmentEnv,
        );
        choices.set(key, found);
      }
      const problem = this.roles.problem(row, found);
      let blocked = blockedBy.get(key);
      if (blocked === undefined && row.environmentApp && row.environmentEnv) {
        const [copy] = await this.copies.findMany({
          where: {
            projectId: { eq: projectId },
            app: { eq: row.environmentApp },
            env: { eq: row.environmentEnv },
          },
          columns: ["id", "redeployError"],
          limit: 1,
        });
        blocked = copy?.redeployError ?? "";
        blockedBy.set(key, blocked);
      }
      const { deletedAt: _deleted, ...rest } = row;
      out.push({
        ...rest,
        ...(problem ? { roleProblem: problem } : {}),
        signInEmail: PersonaEmail.of(row, slug),
        ...(blocked ? { redeployBlocked: blocked } : {}),
      });
    }
    return out;
  }

  /**
   * A live persona of the project by its number, or a 404.
   */
  public async byNumber(projectId: number, number: number): Promise<Persona> {
    const [persona] = await this.personas.findMany({
      where: { projectId: { eq: projectId }, number: { eq: number } },
      limit: 1,
    });
    if (!persona) {
      throw new NotFoundError(`Persona #A${number} not found`);
    }
    return persona;
  }
}
