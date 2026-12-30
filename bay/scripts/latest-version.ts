/**
 * The version CI publishes `@alepha/bay` under for the commit checked out,
 * and whether it publishes it: `release.yml` with `channel=latest`.
 *
 * `<next patch>-latest.<commits since the last release tag>`, from the same
 * `git describe` a Lore built from the commit reports as its version
 * (`MetaResolver.gitDescribe`), since Lore compares the two.
 *
 * Nothing is published at a release's own commit, nor when npm's `main` tag
 * already names this version or a newer one: a second run, or an older
 * commit asked for by hand, would move the tag back.
 *
 * Prints `version=`, `publish=` and `reason=`, for `$GITHUB_OUTPUT`.
 */
import { AlephaError } from "alepha";

import { BayUpgrade } from "../../lore/packages/@lore/core/src/api/schemas/BayUpgrade.ts";

/** npm's dist-tag of the channel. Its `latest` is the last RELEASE. */
export const LATEST_CHANNEL_TAG = "main";

export interface LatestPlan {
  version: string;
  publish: boolean;
  reason: string;
}

export function planLatest(
  describe: string,
  published: string | undefined,
): LatestPlan {
  const version = BayUpgrade.latestOf(describe);
  if (!version) {
    if (/-0-g[0-9a-f]+$/.test(describe)) {
      return {
        version: "",
        publish: false,
        reason: `${describe.replace(/^v|-0-g[0-9a-f]+$/g, "")} is this very commit: the release is the build`,
      };
    }
    throw new AlephaError(
      `git describe answered "${describe}", which names no build`,
    );
  }
  if (published === undefined) {
    return { version, publish: true, reason: "the first build of the channel" };
  }
  const order = BayUpgrade.compare(version, published);
  if (order === undefined) {
    throw new AlephaError(
      `npm's "${LATEST_CHANNEL_TAG}" tag names ${published}, which ${version} cannot be compared with`,
    );
  }
  return order > 0
    ? { version, publish: true, reason: `newer than ${published}` }
    : {
        version,
        publish: false,
        reason: `npm's "${LATEST_CHANNEL_TAG}" tag already names ${published}`,
      };
}

if (import.meta.main) {
  // `--long`: the release's own commit says `1.8.0-0-g<sha>`.
  const git = Bun.spawnSync([
    "git",
    "describe",
    "--tags",
    "--long",
    "--match",
    "[0-9]*.[0-9]*.[0-9]*",
    "--match",
    "v[0-9]*.[0-9]*.[0-9]*",
  ]);
  if (git.exitCode !== 0) throw new AlephaError(git.stderr.toString());
  const answer = await fetch(
    "https://registry.npmjs.org/-/package/@alepha%2fbay/dist-tags",
    { signal: AbortSignal.timeout(30_000) },
  );
  if (!answer.ok) throw new AlephaError(`npm answered ${answer.status}`);
  const tags = (await answer.json()) as Record<string, string>;
  const plan = planLatest(
    git.stdout.toString().trim(),
    tags[LATEST_CHANNEL_TAG],
  );
  console.log(`version=${plan.version}`);
  console.log(`publish=${plan.publish}`);
  console.log(`reason=${plan.reason}`);
}
