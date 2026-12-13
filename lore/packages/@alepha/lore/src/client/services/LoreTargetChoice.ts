import { AlephaError } from "alepha";

/**
 * A machine lent to a project, as `GET /api/projects/:id/machines` lists it.
 */
export interface LentTarget {
  id: string;
  slug: string;
}

/**
 * Which machine a newly created copy deploys to: the one rule, shared.
 *
 * Both creators of a copy reach it: `LoreDeployService.ensureInstance` (the
 * Worker-safe client) and the `lore()` infra adapter's first `up` (through
 * `LoreDeployer`). A second hand-written copy of the rule is how the two would
 * come to put the same app in different places.
 *
 * No imports but `AlephaError`, so the Worker-safe client can carry it.
 */
export class LoreTargetChoice {
  /**
   * The machine a slug names, else the only one lent, else `undefined` when
   * none is lent (the caller then takes the project's deploy account).
   *
   * ⚠️ Unnamed among several is REFUSED (#Q3144, owner 2026-11-06): which
   * machine a copy deploys to is decided on the Lore side, never guessed by a
   * deploy.
   *
   * ⚠️ A slug, never an id, and resolved against the machines lent to THIS
   * project, so a caller cannot point a deploy at somebody else's machine.
   */
  public static pick(
    lent: LentTarget[],
    named: string | undefined,
    copy: string,
  ): LentTarget | undefined {
    const slug = named?.trim();
    if (!slug) {
      if (lent.length > 1) {
        throw new AlephaError(
          `Several machines are lent to this project (${lent.map((it) => it.slug).join(", ")}), so ${copy} needs one chosen. Choose it on the Apps page, or create the copy with \`lore apps instance create --app <app> --env <env> --machine <slug>\`.`,
        );
      }
      return lent[0];
    }
    const matching = lent.filter((it) => it.slug === slug);
    if (matching.length > 1) {
      // A slug is unique per home project, not across the projects that lend
      // to one.
      throw new AlephaError(
        `Two machines called '${slug}' are lent to this project. Choose the copy's machine on the Apps page, or withdraw one of them.`,
      );
    }
    const found = matching[0];
    if (!found) {
      throw new AlephaError(
        `No machine called '${slug}' is lent to this project. ${lent.length ? `Lent here: ${lent.map((it) => it.slug).join(", ")}.` : "None is lent here."}`,
      );
    }
    return found;
  }

  /**
   * The refusal of a copy with no machine and no account to take it.
   */
  public static nowhere(copy: string): AlephaError {
    return new AlephaError(
      `No machine is lent to this project and no account deploys here, so ${copy} would have nowhere to deploy. Buy a server with \`lore machine provision --provider scaleway --project <project>\`, enrol one with \`lore machine create\`, or add an account.`,
    );
  }
}
