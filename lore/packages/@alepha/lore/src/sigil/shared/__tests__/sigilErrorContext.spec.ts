import { describe, expect, it } from "vitest";

import {
  SIGIL_CONTEXT_MAX_KEYS,
  sigilErrorContext,
} from "../sigilErrorContext.ts";

describe("sigilErrorContext", () => {
  it("keeps identifiers under an id's, slug's or state's key: ids, uuids, slugs, statuses", () => {
    expect(
      sigilErrorContext({
        jobId: "7f1c2a9e-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
        projectId: 74,
        organization_id: "org-1",
        id: 3,
        slug: "acme",
        projectSlug: "myapp",
        project_slug: "my-app",
        prompt: "work-quest",
        status: "timed_out",
        kind: "agent",
      }),
    ).toEqual({
      jobId: "7f1c2a9e-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
      projectId: "74",
      organization_id: "org-1",
      id: "3",
      slug: "acme",
      projectSlug: "myapp",
      project_slug: "my-app",
      prompt: "work-quest",
      status: "timed_out",
      kind: "agent",
    });
    expect(sigilErrorContext({ step: "clone", dashboardSlug: "main" })).toEqual(
      {
        step: "clone",
        dashboardSlug: "main",
      },
    );
  });

  it("drops secret/other keys, and free text, emails, paths, URLs and nested values under an allowed key", () => {
    expect(
      sigilErrorContext({
        reason: "It ran past its timeout",
        code: "ECONNRESET",
        token: "tok_secret_123",
        secret: "s3cr3t",
        key: "k_123",
        password: "hunter2",
        email: "someone@example.app",
        ip: "203.0.113.7",
        phone: "+33612345678",
        phoneNumber: "+33612345678",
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
        badSlugSpace: "not a slug",
        badSlugPath: "myapp/secret",
        badSlugEmail: "a@b.app",
        _slug: "leading-underscore",
        slugs: "plural-not-allowed",
      }),
    ).toBeUndefined();
  });

  it("preserves safe numeric memory-probe keys and rejects non-numeric values under them (#Q5688)", () => {
    expect(
      sigilErrorContext({
        target: "heap",
        windows: 5,
        startHeapMb: 112,
        endHeapMb: 185,
        rssMb: 320,
        heapUsedMb: 185.5,
        stack: "none",
      }),
    ).toEqual({
      windows: "5",
      startHeapMb: "112",
      endHeapMb: "185",
      rssMb: "320",
      heapUsedMb: "185.5",
    });

    // Re-scrubbing already-stringified values on sink ingest keeps them.
    expect(
      sigilErrorContext({
        startHeapMb: "112",
        endHeapMb: "185",
        rssMb: "320",
        heapUsedMb: "185.5",
        windows: "5",
      }),
    ).toEqual({
      startHeapMb: "112",
      endHeapMb: "185",
      rssMb: "320",
      heapUsedMb: "185.5",
      windows: "5",
    });

    // Non-numeric strings, booleans, and negative numbers are rejected.
    expect(
      sigilErrorContext({
        startHeapMb: "secret_token",
        endHeapMb: true,
        rssMb: -10,
        heapUsedMb: "10MB",
        windows: Number.NaN,
      }),
    ).toBeUndefined();
  });

  it("keeps the CPU time of a blocked event loop, zero included (#Q6938)", () => {
    const sent = sigilErrorContext({
      target: "process not running",
      inFlight: 2,
      cpuMs: 0,
      stack: "none",
    });
    expect(sent).toEqual({ cpuMs: "0" });
    // The sink scrubs what it received once more.
    expect(sigilErrorContext(sent)).toEqual({ cpuMs: "0" });
    expect(sigilErrorContext({ cpuMs: "a lot" })).toBeUndefined();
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
