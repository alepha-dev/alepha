import { describe, it } from "vitest";

import {
  pullRequestNumberInUrl,
  pullRequestRepositoryUrl,
  repositoryLinks,
  repositoryWebUrl,
} from "../src/api/schemas/repositoryForge.ts";

/**
 * A project's commit and pull request links, built from the repository URL
 * it names by the forge its host is on (#Q4217). GitHub is the one forge
 * implemented; any other host links nothing rather than a guess.
 */
describe("repositoryLinks on GitLab", () => {
  it("builds gitlab.com's links from its host", ({ expect }) => {
    const links = repositoryLinks("https://gitlab.com/acme/dept/api");
    expect(links?.forge).toBe("gitlab");
    expect(links?.commit("abc")).toBe(
      "https://gitlab.com/acme/dept/api/-/commit/abc",
    );
    expect(links?.pullRequest(4)).toBe(
      "https://gitlab.com/acme/dept/api/-/merge_requests/4",
    );
  });

  it("builds a self-hosted GitLab's links when the provider is passed in", ({
    expect,
  }) => {
    expect(
      repositoryLinks("https://git.example.app/acme/api", "gitlab")?.commit(
        "abc",
      ),
    ).toBe("https://git.example.app/acme/api/-/commit/abc");
    expect(repositoryLinks("https://git.example.app/acme/api")).toBeUndefined();
  });

  it("reads a pull request's or a merge request's number and repository", ({
    expect,
  }) => {
    expect(pullRequestNumberInUrl("https://github.com/acme/api/pull/9")).toBe(
      9,
    );
    expect(
      pullRequestNumberInUrl("https://git.example.app/a/b/-/merge_requests/3"),
    ).toBe(3);
    expect(pullRequestNumberInUrl("https://example.app/pulls")).toBeUndefined();
    expect(
      pullRequestRepositoryUrl(
        "https://git.example.app/a/b/-/merge_requests/3",
      ),
    ).toBe("https://git.example.app/a/b");
  });
  it("builds Lore Git's webRoot, commit, and pullRequest links when provider is lore (#Q5379)", ({
    expect,
  }) => {
    expect(repositoryWebUrl("https://lore.example/acme/api.git", "lore")).toBe(
      "https://lore.example/acme/code/api",
    );
    expect(repositoryWebUrl("https://lore.example/acme.git", "lore")).toBe(
      "https://lore.example/acme/code/acme",
    );
    const links = repositoryLinks("https://lore.example/acme/api.git", "lore");
    expect(links?.forge).toBe("lore");
    expect(links?.commit("abc1234")).toBe(
      "https://lore.example/acme/code/api/commit/abc1234",
    );
    expect(links?.pullRequest(7)).toBe(
      "https://lore.example/acme/code/api/pulls/7",
    );
    // Without provider === "lore", unknown host stays unlinked.
    expect(
      repositoryLinks("https://lore.example/acme/api.git"),
    ).toBeUndefined();
  });
});

describe("repositoryLinks", () => {
  it("builds GitHub's commit and pull request links from the repository's root", ({
    expect,
  }) => {
    const links = repositoryLinks("https://github.com/acme/api");
    expect(links?.forge).toBe("github");
    expect(links?.commit("0b35cb375ff")).toBe(
      "https://github.com/acme/api/commit/0b35cb375ff",
    );
    expect(links?.pullRequest(118)).toBe(
      "https://github.com/acme/api/pull/118",
    );
  });

  it("ignores a trailing slash and the host's case", ({ expect }) => {
    expect(repositoryLinks("https://GitHub.com/acme/api/")?.commit("abc")).toBe(
      "https://github.com/acme/api/commit/abc",
    );
  });

  it("links nothing without a URL, from a bare owner/name, or on a forge it does not know", ({
    expect,
  }) => {
    expect(repositoryLinks(undefined)).toBeUndefined();
    expect(repositoryLinks("")).toBeUndefined();
    expect(repositoryLinks("acme/api")).toBeUndefined();
    expect(repositoryLinks("ftp://github.com/acme/api")).toBeUndefined();
    expect(repositoryLinks("https://git.example.app/acme/api")).toBeUndefined();
  });
});

/**
 * The repository's own page, for the project header's git button (#Q4794):
 * any forge on the web, GitHub's ssh form, nothing for another ssh remote.
 */
describe("repositoryWebUrl", () => {
  it("is an http(s) URL on any forge, without a trailing slash or .git", ({
    expect,
  }) => {
    expect(repositoryWebUrl("https://github.com/acme/api")).toBe(
      "https://github.com/acme/api",
    );
    expect(repositoryWebUrl(" https://gitlab.com/acme/api.git/ ")).toBe(
      "https://gitlab.com/acme/api",
    );
    expect(repositoryWebUrl("https://git.example.app:8443/acme/api")).toBe(
      "https://git.example.app:8443/acme/api",
    );
  });

  it("turns GitHub's ssh forms into its page", ({ expect }) => {
    expect(repositoryWebUrl("git@github.com:acme/api.git")).toBe(
      "https://github.com/acme/api",
    );
    expect(repositoryWebUrl("ssh://git@github.com/acme/api.git")).toBe(
      "https://github.com/acme/api",
    );
  });

  it("drops the credentials a clone URL carries", ({ expect }) => {
    expect(repositoryWebUrl("https://user@bitbucket.org/acme/api.git")).toBe(
      "https://bitbucket.org/acme/api",
    );
    expect(repositoryWebUrl("https://me:secret@git.example.app/acme/api")).toBe(
      "https://git.example.app/acme/api",
    );
  });

  it("is nothing without a URL, for another ssh remote or a bare host", ({
    expect,
  }) => {
    expect(repositoryWebUrl(undefined)).toBeUndefined();
    expect(repositoryWebUrl("")).toBeUndefined();
    expect(repositoryWebUrl("acme/api")).toBeUndefined();
    expect(repositoryWebUrl("git@gitlab.com:acme/api.git")).toBeUndefined();
    expect(
      repositoryWebUrl("ssh://git@git.example.app/acme/api"),
    ).toBeUndefined();
    expect(repositoryWebUrl("https://git.example.app/")).toBeUndefined();
  });
});
