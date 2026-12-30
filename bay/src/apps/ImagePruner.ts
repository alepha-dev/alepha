import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import { StackStore } from "../stacks/StackStore.ts";
import { AppDeployer } from "./AppDeployer.ts";
import { AppStore } from "./AppStore.ts";
import { AppSupervisor } from "./AppSupervisor.ts";

/**
 * Deletes the images Bay deployed and no longer needs. Docker keeps every
 * image it ever pulled, so an app deployed twenty times a day filled a 96 GB
 * disk in two weeks (#Q6662).
 *
 * Only a reference Bay recorded is ever deleted, never what `docker images`
 * lists: the host may hold images that are nobody's business here.
 */
export class ImagePruner {
  protected readonly log = $logger();
  protected readonly store = $inject(AppStore);
  protected readonly stacks = $inject(StackStore);
  protected readonly supervisor = $inject(AppSupervisor);

  /**
   * Keep the image an app runs, the one before it (the rollback target) and
   * the newest others up to KEEP_RELEASES; delete the rest. One Docker would
   * not delete stays in the history, for the next deploy to try again.
   */
  public async pruneApp(key: string, previous?: string): Promise<void> {
    const app = this.store.get(key);
    const history = app?.images ?? [];
    const keep = new Set(
      [app?.image, previous].filter((ref) => ref !== undefined),
    );
    for (const ref of history) {
      if (keep.size >= AppDeployer.KEEP_RELEASES) break;
      keep.add(ref);
    }
    const drop = history.filter((ref) => !keep.has(ref));
    if (!drop.length) return;
    // Out of the history first: what it lists counts as in use.
    await this.store.patch(key, (a) => {
      a.images = history.filter((ref) => keep.has(ref));
    });
    const failed = await this.remove(drop);
    if (failed.length)
      await this.store.patch(key, (a) => {
        a.images = [...(a.images ?? []), ...failed];
      });
  }

  /**
   * Delete each image no app and no kept stack revision names, and answer
   * the ones Docker refused. Never throws: a deploy must not fail over an
   * old image. An image known by its id alone is left, since no registry
   * could give it back.
   */
  public async remove(refs: string[]): Promise<string[]> {
    const used = this.digestsInUse();
    const failed: string[] = [];
    for (const ref of new Set(refs)) {
      const digest = ImagePruner.digestOf(ref);
      if (!digest || used.has(digest)) continue;
      try {
        await this.supervisor.docker.removeImage(ref);
        this.log.info("Deleted an image no longer needed", { image: ref });
      } catch (error) {
        failed.push(ref);
        this.log.warn("Could not delete an image no longer needed", {
          image: ref,
          error,
        });
      }
    }
    return failed;
  }

  /** By digest, not by reference: `acme:1.0@sha256:...` and `acme@sha256:...` are one image. */
  protected digestsInUse(): Set<string> {
    const refs = [
      ...this.store
        .list()
        .flatMap((a) => [a.image, a.runtimeImage, ...(a.images ?? [])]),
      ...this.stacks
        .list()
        .flatMap((s) => s.revisions.flatMap((r) => Object.values(r.digests))),
    ];
    return new Set(
      refs
        .map((ref) => (ref ? ImagePruner.digestOf(ref) : undefined))
        .filter((digest) => digest !== undefined),
    );
  }

  protected static digestOf(ref: string): string | undefined {
    const at = ref.indexOf("@sha256:");
    return at < 0 ? undefined : ref.slice(at + 1);
  }
}
