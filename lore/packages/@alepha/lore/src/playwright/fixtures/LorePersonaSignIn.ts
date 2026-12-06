import { resolveLoreUrl } from "../../client/loreUrl.ts";

/**
 * Where a fixture asks Lore for persona sign-in URLs (#Q4602), from the
 * same variables the reporter reads: `LORE_URL`, `LORE_API_KEY`,
 * `LORE_PROJECT`, `LORE_APP`, `LORE_ENV`.
 */
export interface LorePersonaSignInOptions {
  url?: string;
  apiKey?: string;
  project?: string | number;
  app?: string;
  env?: string;
}

/**
 * Mints persona sign-in URLs through Lore's API (#Q4602): what the
 * `loginAs` fixture opens in the test's page. No Playwright import, so the
 * same code serves a setup project that saves one storage state per
 * persona.
 *
 * A persona is named by its number (`3`, `"A3"`, `"#A3"`) or its name
 * (`"Léa"`, case-insensitive); a use case's actor by the use case
 * (`"@U7"`, its first actor). The key must be an ordinary API key: an agent
 * job's key (`ak_lorejob_…`) works on Lore's MCP only, and is refused here
 * with that reason rather than with a 401 from the API.
 */
export class LorePersonaSignIn {
  protected readonly urlOption: string | undefined;
  protected readonly apiKey: string | undefined;
  protected readonly project: string | number | undefined;
  protected readonly app: string | undefined;
  protected readonly env: string | undefined;
  protected projectId?: number;

  constructor(options: LorePersonaSignInOptions = {}) {
    const env: Record<string, string | undefined> =
      typeof process === "undefined" ? {} : process.env;
    this.urlOption = options.url ?? env.LORE_URL;
    this.apiKey = options.apiKey ?? env.LORE_API_KEY;
    this.project = options.project ?? env.LORE_PROJECT;
    this.app = options.app ?? env.LORE_APP;
    this.env = options.env ?? env.LORE_ENV;
  }

  /**
   * The instance, resolved when first asked for rather than in the
   * constructor: a suite that never signs a persona in needs no `LORE_URL`.
   * Throws `LoreNoInstanceError` when nothing names one (#Q4777).
   */
  protected get url(): string {
    return resolveLoreUrl(this.urlOption);
  }

  /**
   * A URL that signs `persona` in on the copy, valid about 60 seconds, once.
   */
  public async signInUrl(
    persona: string | number,
    options: { redirect?: string } = {},
  ): Promise<string> {
    const projectId = await this.resolveProject();
    const number = await this.personaNumber(projectId, persona);
    const response = await fetch(
      `${this.url}/api/signInAsPersona/${projectId}/${number}`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({
          ...(this.app ? { app: this.app } : {}),
          ...(this.env ? { env: this.env } : {}),
          ...(options.redirect ? { redirect: options.redirect } : {}),
        }),
      },
    );
    if (!response.ok) {
      throw new Error(
        `[lore] Lore refused to sign persona ${persona} in: ${response.status} ${await this.reason(response)}`,
      );
    }
    return ((await response.json()) as { url: string }).url;
  }

  /**
   * The persona number a reference names.
   */
  public async personaNumber(
    projectId: number,
    persona: string | number,
  ): Promise<number> {
    if (typeof persona === "number") return persona;
    const text = persona.trim();
    const numbered = /^#?A?(\d+)$/i.exec(text);
    if (numbered) return Number(numbered[1]);
    const useCase = /^@?U(\d+)$/i.exec(text);
    if (useCase) {
      const response = await fetch(
        `${this.url}/api/getUseCase/${projectId}/${useCase[1]}`,
        { headers: this.headers() },
      );
      if (!response.ok) {
        throw new Error(
          `[lore] No use case #U${useCase[1]}: ${response.status} ${await this.reason(response)}`,
        );
      }
      const found = (await response.json()) as {
        actors?: Array<{ number: number }>;
      };
      const actor = found.actors?.[0];
      if (!actor) {
        throw new Error(`[lore] Use case #U${useCase[1]} names no actor.`);
      }
      return actor.number;
    }
    const response = await fetch(`${this.url}/api/getPersonas/${projectId}`, {
      headers: this.headers(),
    });
    if (!response.ok) {
      throw new Error(
        `[lore] Could not list the personas: ${response.status} ${await this.reason(response)}`,
      );
    }
    const list = (await response.json()) as Array<{
      number: number;
      name: string;
    }>;
    const match = list.filter(
      (it) => it.name.toLowerCase() === text.toLowerCase(),
    );
    if (match.length !== 1) {
      throw new Error(
        match.length
          ? `[lore] ${match.length} personas are named '${text}': name one by its number (A3).`
          : `[lore] No persona named '${text}'.`,
      );
    }
    return match[0]!.number;
  }

  protected async resolveProject(): Promise<number> {
    if (this.projectId !== undefined) return this.projectId;
    if (!this.apiKey) {
      throw new Error("[lore] LORE_API_KEY is required to sign a persona in.");
    }
    if (this.apiKey.startsWith("ak_lorejob_")) {
      throw new Error(
        "[lore] LORE_API_KEY is an agent job's key, which works on Lore's MCP only: create an API key in Lore (Settings › API keys) for the tests.",
      );
    }
    if (this.project === undefined || this.project === "") {
      throw new Error("[lore] LORE_PROJECT is required to sign a persona in.");
    }
    if (typeof this.project === "number" || /^\d+$/.test(this.project)) {
      this.projectId = Number(this.project);
      return this.projectId;
    }
    const response = await fetch(
      `${this.url}/api/projects/by-slug/${encodeURIComponent(this.project)}`,
      { headers: this.headers() },
    );
    if (!response.ok) {
      throw new Error(
        `[lore] No project '${this.project}' at ${this.url}: ${response.status}`,
      );
    }
    this.projectId = ((await response.json()) as { id: number }).id;
    return this.projectId;
  }

  protected headers(): Record<string, string> {
    return {
      authorization: `Bearer ${this.apiKey}`,
      "content-type": "application/json",
    };
  }

  protected async reason(response: Response): Promise<string> {
    const text = await response.text();
    try {
      return (JSON.parse(text) as { message?: string }).message ?? text;
    } catch {
      return text;
    }
  }
}
