import { describe, expect, it } from "vitest";

import { jobGitHubCredential } from "./jobGitHubCredential.ts";

describe("jobGitHubCredential (#Q6032)", () => {
  const job = (credential?: "app" | "host") => ({ input: { credential } });

  it("names the credential of a job on a GitHub repository", () => {
    for (const url of [
      "https://github.com/acme/web",
      "git@github.com:acme/web.git",
    ]) {
      expect(jobGitHubCredential(job("app"), url)).toBe("app");
      expect(jobGitHubCredential(job("host"), url)).toBe("host");
      expect(jobGitHubCredential(job(), url)).toBeUndefined();
    }
  });

  it("names none for another forge, whose token is recorded as `app` too", () => {
    expect(
      jobGitHubCredential(job("app"), "https://gitlab.com/acme/web"),
    ).toBeUndefined();
    expect(jobGitHubCredential(job("app"), undefined)).toBeUndefined();
    expect(
      jobGitHubCredential(undefined, "https://github.com/acme/web"),
    ).toBeUndefined();
  });
});
