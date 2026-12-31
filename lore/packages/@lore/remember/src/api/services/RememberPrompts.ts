import {
  ProjectSecurityService,
  type PromptArgContext,
  PromptRegistry,
  type PromptRulesFolio,
} from "@lore/core/api";
import {
  formatReference,
  type Project,
  PROMPT_RULES_MAX_CHARS,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { type Folio, folios } from "../entities/folios.ts";
import { FolioSearchTerms } from "./FolioSearchTerms.ts";

/**
 * The folio arg of the prompts registry (#Q4343): what fills a prompt's
 * `{{folio.*}}`, read by the folio's number, and the folios its select
 * lists. Registered here because Remember owns folios; Requirements'
 * `import-specification` is the built-in that takes one.
 *
 * And the reader of a prompt's rules folio (#Q6670): the text a run carries,
 * or why it cannot be read.
 */
export class RememberPrompts {
  protected readonly registry = $inject(PromptRegistry);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly searchTerms = $inject(FolioSearchTerms);
  protected readonly folios = $repository(folios);

  constructor() {
    this.registry.registerArg({
      type: "folio",
      permission: "folio:read",
      resolve: (context) => this.folioOf(context),
    });
    this.registry.registerOptions("folio", (projectId) =>
      this.folioOptions(projectId),
    );
    this.registry.registerRules({
      permission: "folio:read",
      resolve: (projectId, reference) => this.rulesIdOf(projectId, reference),
      read: (project, ids) => this.rulesFolios(project, ids),
      search: (projectId, query, limit) =>
        this.rulesSearch(projectId, query, limit),
    });
  }

  protected async rulesIdOf(
    projectId: number,
    reference: string,
  ): Promise<string | undefined> {
    const number = this.numberOf(reference);
    if (number === undefined) return undefined;
    const folio = await this.folios.findOne({
      where: { projectId: { eq: projectId }, shortId: { eq: number } },
    });
    return folio?.id;
  }

  /**
   * The rules folios of these ids. A deleted one is read too, to say so.
   */
  protected async rulesFolios(
    project: Pick<Project, "id" | "slug">,
    ids: string[],
  ): Promise<Map<string, PromptRulesFolio>> {
    const [rows, capabilities] = await Promise.all([
      this.folios.findMany(
        { where: { projectId: { eq: project.id }, id: { inArray: ids } } },
        { force: true },
      ),
      this.security.capabilitiesOf(project.id),
    ]);
    const on = this.security.hasCapability(capabilities, "remember");
    const byId = new Map(rows.map((row) => [row.id, row]));
    return new Map(
      ids.map((id): [string, PromptRulesFolio] => {
        const folio = byId.get(id);
        if (!folio) {
          return [
            id,
            {
              reason:
                "The prompt's rules folio is not in this project any more",
            },
          ];
        }
        const reference = formatReference("folio", folio.shortId);
        const problem = on
          ? this.rulesProblem(folio)
          : "cannot be read: this project has Remember off";
        return [
          id,
          {
            number: folio.shortId,
            reference,
            title: folio.title,
            url: `${this.registry.projectUrlOf(project)}/folios/${folio.shortId}`,
            ...(problem
              ? { reason: `The prompt's rules folio ${reference} ${problem}` }
              : { text: folio.content }),
          },
        ];
      }),
    );
  }

  /**
   * The text folios a prompt may link (#Q6672), searched by the server: a
   * project may hold thousands, so no list of them is ever whole. A number
   * comes first, whatever titles hold it too.
   */
  protected async rulesSearch(
    projectId: number,
    query: string,
    limit: number,
  ): Promise<Array<{ number: number; title: string }>> {
    const capabilities = await this.security.capabilitiesOf(projectId);
    if (!this.security.hasCapability(capabilities, "remember")) return [];
    const linkable = {
      projectId: { eq: projectId },
      type: { eq: "text" as const },
      protected: { eq: false },
    };
    const number = this.numberOf(query);
    const [numbered, titled] = await Promise.all([
      number === undefined
        ? undefined
        : this.folios.findOne({
            where: { ...linkable, shortId: { eq: number } },
          }),
      this.folios.findMany({
        where: {
          and: [linkable, ...this.searchTerms.conditions("title", query)],
        },
        columns: ["id", "shortId", "title"],
        orderBy: [
          { column: "updatedAt", direction: "desc" },
          { column: "shortId", direction: "desc" },
        ],
        limit,
      }),
    ]);
    return [
      ...(numbered ? [numbered] : []),
      ...titled.filter((it) => it.id !== numbered?.id),
    ]
      .slice(0, limit)
      .map((it) => ({ number: it.shortId, title: it.title }));
  }

  /**
   * What keeps a run from reading a rules folio, or nothing.
   */
  protected rulesProblem(folio: Folio): string | undefined {
    if (folio.deletedAt) return "is deleted";
    if (folio.protected) return "is encrypted";
    if (folio.type !== "text") return `is a ${folio.type}, not a text folio`;
    if (!folio.content.trim()) return "is empty";
    if (folio.content.length > PROMPT_RULES_MAX_CHARS) {
      return `has ${folio.content.length} characters, over the ${PROMPT_RULES_MAX_CHARS} a run may read`;
    }
    return undefined;
  }

  /**
   * The digits of `12`, `#12`, `#F12`.
   */
  protected numberOf(value: string): number | undefined {
    const match = /^#?[A-Za-z]?(\d{1,9})$/.exec(value.trim());
    return match ? Number(match[1]) : undefined;
  }

  protected async folioOf(context: PromptArgContext) {
    const number = this.numberOf(context.value);
    if (number === undefined) return undefined;
    const folio = await this.folios.findOne({
      where: {
        projectId: { eq: context.project.id },
        shortId: { eq: number },
      },
    });
    if (!folio) return undefined;
    return {
      gone: !!folio.deletedAt,
      fields: {
        reference: formatReference("folio", folio.shortId),
        title: folio.title,
        url: `${context.projectUrl}/folios/${folio.shortId}`,
        number: folio.shortId,
        id: folio.id,
      },
    };
  }

  /**
   * The newest folios, never a deleted one.
   */
  protected async folioOptions(projectId: number) {
    const rows = await this.folios.findMany({
      where: { projectId: { eq: projectId } },
      columns: ["shortId", "title", "deletedAt"],
      orderBy: [{ column: "shortId", direction: "desc" }],
      limit: 200,
    });
    return rows
      .filter((it) => !it.deletedAt)
      .map((it) => ({
        value: String(it.shortId),
        label: `${formatReference("folio", it.shortId)} ${it.title}`,
      }));
  }
}
