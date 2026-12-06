import { describe, expect, it } from "vitest";

import {
  SIGIL_CONTEXT_MAX_KEYS,
  sigilErrorContext,
} from "../sigilErrorContext.ts";

describe("sigilErrorContext", () => {
  it("keeps identifiers under an id's key or a state's: ids, uuids, slugs, statuses", () => {
    expect(
      sigilErrorContext({
        jobId: "7f1c2a9e-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
        projectId: 74,
        organization_id: "org-1",
        id: 3,
        prompt: "work-quest",
        status: "timed_out",
        kind: "agent",
        step: "clone",
      }),
    ).toEqual({
      jobId: "7f1c2a9e-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
      projectId: "74",
      organization_id: "org-1",
      id: "3",
      prompt: "work-quest",
      status: "timed_out",
      kind: "agent",
      step: "clone",
    });
  });

  it("drops every other key, and free text, emails, paths, URLs and nested values under an id's key", () => {
    expect(
      sigilErrorContext({
        reason: "It ran past its timeout",
        code: "ECONNRESET",
        ip: "203.0.113.7",
        phone: "+33612345678",
        pass: "hunter2",
        csrf: "Zm9vYmFy",
        host: "7f1c2a9e-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
        retried: false,
        pathId: "/home/someone/.ssh/id_rsa",
        webhookId: "https://hooks.example.app/T0/B0",
        emailId: "someone@example.app",
        queryId: "a?token=x",
        nestedId: { jobId: "x" },
        listId: ["a"],
        apiKey: "abc123",
        accessToken: "abc123",
        nanId: Number.NaN,
        emptyId: "",
        longId: "a".repeat(129),
        "bad Id": "x",
      }),
    ).toBeUndefined();
  });

  it("reads plain objects only, and stops at its cap", () => {
    expect(sigilErrorContext(new Error("x"))).toBeUndefined();
    expect(sigilErrorContext("jobId")).toBeUndefined();
    expect(sigilErrorContext(null)).toBeUndefined();
    const many = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`k${i}Id`, i]),
    );
    expect(Object.keys(sigilErrorContext(many) ?? {})).toHaveLength(
      SIGIL_CONTEXT_MAX_KEYS,
    );
  });
});
