import { $inject, Alepha } from "alepha";

import { repositoryWebUrl } from "../../../api/schemas/repositoryForge.ts";
import { currentProjectAtom } from "../atoms/currentProjectAtom.ts";
import { usePullRequestReferences } from "../components/shared/element/usePullRequestReferences.ts";
import { lazyPart } from "../components/shared/lazyPart.tsx";
import { ElementReferenceRegistry } from "../registries/ElementReferenceRegistry.ts";

/**
 * Registers the `pull_request` (`#PR<number>`) reference kind on
 * `ElementReferenceRegistry` (#Q5696): `[[` picker suggestions, link
 * resolution (native Lore `/:projectSlug/code/pulls/:number` or external
 * forge `pr.url`), and hover preview card.
 */
export class PullRequestShell {
  protected readonly alepha = $inject(Alepha);
  protected readonly references = $inject(ElementReferenceRegistry);

  constructor() {
    this.references.register({
      kind: "pull_request",
      order: 35,
      brokenKey: "folios.wikilink.broken.pullRequestNotFound",
      href: (projectSlug, ref) =>
        ref.url ?? `/${projectSlug}/code/pulls/${ref.number}`,
      match: (path, projectSlug) => this.matchPath(path, projectSlug),
      preview: lazyPart(
        () =>
          import("../components/shared/element/PullRequestReferencePreview.tsx"),
      ),
      useReferences: usePullRequestReferences,
    });
  }

  protected matchPath(path: string, projectSlug: string): string | undefined {
    const nativeMatch = /^\/([^/]+)\/code\/pulls\/(\d+)(?:[#?]|$)/.exec(path);
    if (nativeMatch && nativeMatch[1] === projectSlug) {
      return nativeMatch[2];
    }

    const project = this.alepha.store.get(currentProjectAtom);
    if (!project?.repositoryUrl || project.repositoryProvider === "lore") {
      return undefined;
    }
    const web = repositoryWebUrl(
      project.repositoryUrl,
      project.repositoryProvider,
    );
    if (!web) return undefined;
    try {
      const repoPath = new URL(web).pathname.replace(/\/+$/, "");
      if (!repoPath || !path.startsWith(`${repoPath}/`)) return undefined;
      const tail = path.slice(repoPath.length);
      const externalMatch =
        /^\/(?:pull|-\/merge_requests)\/(\d+)(?:[#?]|$)/.exec(tail);
      return externalMatch?.[1];
    } catch {
      return undefined;
    }
  }
}
