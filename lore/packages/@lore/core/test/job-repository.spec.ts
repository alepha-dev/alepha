import { describe, it } from "vitest";

import {
  isGitHubRepository,
  jobRepositoryOf,
} from "../src/api/schemas/jobRepository.ts";
import { projectRepositoryUrlSchema } from "../src/api/schemas/projectRepositoryUrlSchema.ts";

/**
 * Any git repository (#Q4644): what a job is prepared from, and what a
 * project's repository URL may be set to by hand. Bay's `validRepository`
 * takes the same remotes.
 */
describe("a job's repository", () => {
  it("names GitHub in its one form, and keeps any other git remote as typed", ({
    expect,
  }) => {
    expect(jobRepositoryOf("git@github.com:acme/web.git")).toBe(
      "https://github.com/acme/web",
    );
    expect(jobRepositoryOf("https://www.github.com/acme/web/")).toBe(
      "https://github.com/acme/web",
    );
    for (const remote of [
      "https://gitlab.com/acme/web",
      "https://dev.azure.com/acme/web/_git/app",
      "ssh://git@git.example.com:2222/acme/web.git",
      "git@git.example.com:acme/web.git",
    ]) {
      expect(jobRepositoryOf(remote)).toBe(remote);
      expect(isGitHubRepository(jobRepositoryOf(remote)!)).toBe(false);
    }
    expect(isGitHubRepository("https://github.com/acme/web")).toBe(true);
  });

  it("refuses a file URL, an ext transport, a local path, an option and a password", ({
    expect,
  }) => {
    for (const bad of [
      "file:///srv/repo",
      "ext::sh -c touch% /tmp/x",
      "/srv/repo",
      "-oProxyCommand=sh",
      "https://me:secret@git.example.com/acme/web",
      "git@git.example.com:../etc",
      "https://github.com/acme/web/tree/main",
    ]) {
      expect(jobRepositoryOf(bad)).toBeUndefined();
    }
  });

  it("lets a project's repository be set to an ssh remote by hand, and still refuses a bare slug", ({
    expect,
  }) => {
    expect(
      projectRepositoryUrlSchema.parse("git@git.example.com:acme/web.git"),
    ).toBe("git@git.example.com:acme/web.git");
    expect(
      projectRepositoryUrlSchema.parse("ssh://git@git.example.com/acme/web"),
    ).toBe("ssh://git@git.example.com/acme/web");
    expect(() => projectRepositoryUrlSchema.parse("acme/web")).toThrow();
    expect(() =>
      projectRepositoryUrlSchema.parse("git@git.example.com:../etc"),
    ).toThrow();
  });
});
