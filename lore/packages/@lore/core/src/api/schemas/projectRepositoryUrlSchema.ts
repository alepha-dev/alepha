import { AlephaError, z } from "alepha";

import { gitRemoteOf } from "./jobRepository.ts";

/**
 * The one repository a project's commits live in, on its forge (#Q4217,
 * back after Lore's own git hosting went).
 *
 * A full absolute URL rather than a slug plus a provider setting, because
 * **one project is one repository, always** (owner's call, 2026-08-29). The
 * slug-plus-provider shape existed to survive a project spanning several
 * repositories, and that case is ruled out rather than designed for.
 *
 * No provider field either: the forge is found from the host
 * (`repositoryForge.ts`), which knows GitHub today.
 *
 * ⚠️ A bare `feunard/alepha` is a stated error, not a silently broken link.
 * It is the shape a person most plausibly types, and the failure it produces
 * without this rule is a href that resolves against lore.alepha.app.
 *
 * The trailing slash is stripped on the way in so the rail can append a path
 * without guessing whether it already has one. Query and hash are refused for
 * the same reason: everything after the repository root is Lore's to add.
 *
 * Any git remote is accepted since #Q4644, typed by hand: an http(s) URL as
 * before, or an `ssh://` or scp-like `user@host:path` remote, which agent jobs
 * clone with the host's own credentials. Never a `file://` URL, an `ext::`
 * transport, a local path or a value that starts with a dash.
 *
 * ⚠️ Enforced on **write only**, like `projectTitleSchema`. Never validate a
 * stored value on read.
 */
export const projectRepositoryUrlSchema = z
  .string()
  .trim()
  .max(200)
  .transform((value) => value.replace(/\/+$/, ""))
  .refine(
    (value) => {
      // An ssh remote, which `new URL` would misread or refuse (#Q4644).
      if (/^ssh:\/\//i.test(value) || /^[^/:]+@[^/:]+:/.test(value)) {
        if (!gitRemoteOf(value)) {
          throw new AlephaError(
            "The repository must be a git remote, such as git@git.example.com:team/app.git or ssh://git@git.example.com/team/app.git",
          );
        }
        return true;
      }
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        throw new AlephaError(
          "The repository must be a full URL or a git remote, such as https://github.com/you/your-repo or git@git.example.com:team/app.git",
        );
      }
      if (url.protocol !== "https:" && url.protocol !== "http:") {
        throw new AlephaError("The repository URL must be http or https");
      }
      if (url.search || url.hash) {
        throw new AlephaError(
          "The repository URL must be the repository's root, with no query or fragment",
        );
      }
      return true;
    },
    { message: "Invalid repository URL" },
  );
