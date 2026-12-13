import { $inject, AlephaError } from "alepha";
import { CommandError } from "alepha/command";
import { ForbiddenError, isHttpError, UnauthorizedError } from "alepha/server";

import { LoreClientService } from "./LoreClientService.ts";

/**
 * What a guarded command learned before it failed, for the sentence it fails
 * with. Filled in as the handler goes, which is why it is an object rather
 * than an argument known up front.
 */
export interface LoreRefusalContext {
  /**
   * The project the command resolved, as the caller named it.
   */
  project?: string;
}

/**
 * Turns the ways a `lore project`, `quest`, `folio`, `host`, `registry` or
 * `stack` call is refused into an exit code and a sentence naming the fix.
 *
 * | Cause | What arrives | Exit |
 * | --- | --- | --- |
 * | No credential | `CommandError` from {@link LoreClientService.authorization} | 3 |
 * | Credential not accepted | `UnauthorizedError` from the registry | 3 |
 * | App-scope permission missing | `ForbiddenError` from the registry | 4 |
 * | Project rank missing | `HttpError` 403 from the call | 4 |
 * | Unreachable remote | `AlephaError` from the registry fetch | 1 |
 * | Any other refusal with a sentence | `HttpError` 4xx from the call | 1 |
 *
 * ## ⚠️ Why every one of them needs translating
 *
 * `CliProvider` reports a `CommandError` as a reason and an exit code, and
 * rethrows anything else, which reaches `run()` as `Alepha failed to start`
 * plus a stack and exit 1. Before this, that is what every `lore` refusal
 * looked like, an expired credential included.
 *
 * ## Why here and not in `alepha/command`
 *
 * A remote call's error is an `HttpError`, which lives in `alepha/server`,
 * and the command module does not depend on it.
 *
 * ## ⚠️ The credential that is not accepted is the row a stub gets wrong
 *
 * `ServerSecurityProvider` swallows a bearer it cannot resolve and carries on
 * as anonymous, so `/api/_links` answers 200 with no secured action in it,
 * and the call fails as `Action getQuests not found.` A device token expires;
 * this is what that looks like. A self-hosted Lore older than the action says
 * the same thing, so the sentence names both.
 *
 * ## Registry refusals are told apart by their missing `requestId`
 *
 * `LinkProvider` throws `ForbiddenError` and `UnauthorizedError` itself,
 * before the action's request leaves. A refused request rebuilds as the same
 * classes (`HttpClient` rebuilds every registered error from the response
 * body), but a response always carries the `requestId` the router stamped in
 * `data`, and the registry's own refusals never do.
 *
 * ⚠️ Not re-exported from `index.ts`: it is part of how the `lore` binary
 * behaves, not an API. The nine verbs older than epic #45 are not guarded by
 * it, deliberately: what each of `lore apps deploy`'s failures should exit
 * with is a different change.
 */
export class LoreRefusals {
  public static readonly EXIT_FAILURE = 1;
  public static readonly EXIT_NOT_AUTHENTICATED = 3;
  public static readonly EXIT_FORBIDDEN = 4;

  /**
   * A server sentence that names its project already, as
   * `ProjectSecurityService.assertRankIn` writes it: `Project <slug>, the
   * borrower: ...`, or `Project #<id>, ...` to a stranger.
   */
  public static readonly NAMES_PROJECT = /^Project [^\s,:]+, [^:]+: /;

  protected readonly client = $inject(LoreClientService);

  /**
   * Run a command's work, and fail with a translated refusal.
   *
   * ```ts
   * const context: LoreRefusalContext = {};
   * await this.refusals.guard(context, async () => {
   *   context.project = this.client.resolveProject(flags.project);
   *   ...
   * });
   * ```
   */
  public async guard<T>(
    context: LoreRefusalContext,
    work: () => Promise<T>,
  ): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw this.translate(error, context);
    }
  }

  /**
   * The refusal a caller should see for `error`, or `error` itself when it
   * is not one of the causes this knows.
   */
  public translate(error: unknown, context: LoreRefusalContext = {}): unknown {
    if (error instanceof CommandError) {
      return error;
    }

    const host = this.client.hostname();

    if (error instanceof ForbiddenError && !error.data.requestId) {
      return new CommandError(
        { exitCode: LoreRefusals.EXIT_FORBIDDEN },
        {
          message: `${error.message} The role of this account on ${host}, or the permission scope of LORE_API_KEY, does not grant ${this.actionOf(error)}.`,
          cause: error,
        },
      );
    }

    if (error instanceof UnauthorizedError && !error.data.requestId) {
      const action = this.actionOf(error);
      return new CommandError(
        { exitCode: LoreRefusals.EXIT_NOT_AUTHENTICATED },
        {
          message: `${error.message} Either the credential for ${host} was not accepted (it expired or was revoked: run \`lore login\` again, or check LORE_API_KEY), or this Lore does not have ${action}.`,
          cause: error,
        },
      );
    }

    if (isHttpError(error, 401)) {
      return new CommandError(
        { exitCode: LoreRefusals.EXIT_NOT_AUTHENTICATED },
        {
          message: `${error.message} The credential for ${host} was not accepted: run \`lore login\` again, or check LORE_API_KEY.`,
          cause: error,
        },
      );
    }

    if (isHttpError(error, 403)) {
      // The server's sentence already names the rank and who can grant it
      // (`RankService.refusal`). The project is the one thing it leaves out,
      // so it is prefixed and the sentence is never rewritten. A refusal from
      // a project the command did not name (the borrower of a loan, the
      // target of a move) names that project itself, and keeps it: the
      // command's project would send the reader to the wrong owner.
      return new CommandError(
        { exitCode: LoreRefusals.EXIT_FORBIDDEN },
        {
          message:
            context.project && !LoreRefusals.NAMES_PROJECT.test(error.message)
              ? `Project ${context.project}: ${error.message}`
              : error.message,
          cause: error,
        },
      );
    }

    if (isHttpError(error) && error.status >= 400 && error.status < 500) {
      // Everything else the server refused with a sentence of its own: a
      // quest that does not exist, an objective still open, a frozen epic.
      // Exit 1, and the sentence as the server wrote it.
      return new CommandError(
        { exitCode: LoreRefusals.EXIT_FAILURE },
        {
          message: context.project
            ? `Project ${context.project}: ${error.message}`
            : error.message,
          cause: error,
        },
      );
    }

    if (this.isUnreachable(error)) {
      return new CommandError(
        { exitCode: LoreRefusals.EXIT_FAILURE },
        {
          message: `Could not reach Lore at ${host}. Check LORE_URL, and that the instance is up.`,
          cause: error,
        },
      );
    }

    return error;
  }

  /**
   * The action a registry refusal names, from `LinkProvider`'s own sentence.
   */
  protected actionOf(error: Error): string {
    return /^Action (\S+) /.exec(error.message)?.[1] ?? "this action";
  }

  /**
   * The registry fetch failed, or a call never got an answer.
   *
   * Never exit 4, whatever the fetch's cause looked like: an unreachable
   * host is the failure most easily misread as a permission problem.
   */
  protected isUnreachable(error: unknown): boolean {
    if (
      error instanceof AlephaError &&
      error.message.startsWith("Could not fetch the action registry")
    ) {
      return true;
    }
    return error instanceof TypeError && error.message === "fetch failed";
  }
}
