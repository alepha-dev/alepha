import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { HostCloudflareService } from "../src/api/index.ts";
import {
  CLOUDFLARE_TOKEN_TEMPLATE,
  cloudflareTokenTemplateUrl,
} from "../src/schemas/index.ts";

/**
 * The drift guard `PERMISSION_PROBES`'s own JSDoc says does not exist.
 *
 * One list is checked at save time, another pre-fills the dashboard form a
 * person mints their token on. They have to name the same permissions,
 * and nothing else in the build can notice when they stop: `check:docs`
 * reads code samples, not two arrays in two files.
 *
 * ⚠️ Paired by PROBE KEY, never by index. Matching on order would go green
 * on a diff that reordered one list, and the pairing is the thing being
 * asserted - a seventh probe with no template row mints a token Lore then
 * refuses, which is a worse failure than the tedium the link removes.
 */
describe("the Cloudflare token template", () => {
  it("names exactly the permissions Lore probes for", () => {
    const probes = HostCloudflareService.PERMISSION_PROBES.map(
      (probe) => probe.key,
    ).sort();
    const rows = CLOUDFLARE_TOKEN_TEMPLATE.flatMap((row) =>
      row.probe ? [row.probe] : [],
    ).sort();

    expect(rows).toEqual(probes);
  });

  it("marks every row no save-time probe checks as a zone row", () => {
    // DNS: Edit is zone-scoped: there is no zone to probe when the token is
    // saved, so it is checked per zone when a front door adopts a domain.
    const unprobed = CLOUDFLARE_TOKEN_TEMPLATE.filter((row) => !row.probe);

    expect(unprobed.map((row) => [row.key, row.scope])).toEqual([
      ["dns", "zone"],
    ]);
  });

  it("keeps the two lists the same length, so a duplicate cannot hide a gap", () => {
    // ⚠️ Sorted key equality above would still pass if one list held a
    // duplicate and the other a row it is missing. This is the half that
    // catches it.
    const probed = CLOUDFLARE_TOKEN_TEMPLATE.filter((row) => row.probe);
    expect(probed).toHaveLength(HostCloudflareService.PERMISSION_PROBES.length);
    expect(new Set(probed.map((row) => row.probe)).size).toBe(probed.length);
  });

  it("spells R2's key the way the template namespace does", () => {
    // ⚠️ `workers_r2`, not `workers_r2_storage`. The template keys and the
    // dashboard's labels do not match everywhere, and a key derived from a
    // label is silently dropped by the form.
    const r2 = CLOUDFLARE_TOKEN_TEMPLATE.find((row) => row.probe === "r2");

    expect(r2?.key).toBe("workers_r2");
  });

  it("builds a URL whose permissions decode back to every pair", () => {
    // Decoded, not matched as a substring of the encoded blob: a test on the
    // raw string passes for a URL no browser can parse.
    const url = new URL(cloudflareTokenTemplateUrl());
    const decoded = JSON.parse(
      url.searchParams.get("permissionGroupKeys") ?? "[]",
    );

    expect(url.origin + url.pathname).toBe(
      "https://dash.cloudflare.com/profile/api-tokens",
    );
    expect(decoded).toEqual(
      CLOUDFLARE_TOKEN_TEMPLATE.map((row) => ({
        key: row.key,
        type: row.type,
      })),
    );
  });

  it("is the same URL the guide prints, character for character", () => {
    /*
     * ⚠️ The third copy the module's own doc warns about, and the only one
     * a person actually reads. A guide link that drifts from the builder
     * mints a token Lore then refuses, and the person followed our own
     * documentation to get it.
     *
     * Compared as a STRING rather than by decoding both: two URLs that
     * decode alike can still differ in encoding, and this is the copy
     * somebody pastes into an address bar.
     */
    const guide = readFileSync(
      resolve(
        import.meta.dirname,
        "../../../../docs/6-ship/7-cloudflare-token.md",
      ),
      "utf8",
    );

    expect(guide).toContain(cloudflareTokenTemplateUrl());
  });

  it("carries no secret in the query string", () => {
    // The rule stated as a test, so a later change that "helpfully" adds the
    // token to the link goes red. A query string lands in browser history,
    // in a referrer and in any proxy's log.
    const url = new URL(cloudflareTokenTemplateUrl());

    expect([...url.searchParams.keys()].sort()).toEqual([
      "accountId",
      "name",
      "permissionGroupKeys",
      "zoneId",
    ]);
  });

  describe("split by account capability (#Q4959)", () => {
    const keysOf = (capabilities: string[]) =>
      JSON.parse(
        new URL(cloudflareTokenTemplateUrl(capabilities)).searchParams.get(
          "permissionGroupKeys",
        ) ?? "[]",
      ).map((it: { key: string }) => it.key);

    it("asks only for what deploy needs", () => {
      expect(keysOf(["deploy"])).toEqual([
        "account_settings",
        "workers_scripts",
        "d1",
        "workers_kv_storage",
        "workers_r2",
        "queues",
      ]);
    });

    it("asks only for what ingress needs, DNS included", () => {
      expect(keysOf(["ingress"])).toEqual([
        "account_settings",
        "argotunnel",
        "notification",
        "dns",
      ]);
    });

    it("asks for every row with both, and with none named", () => {
      const all = CLOUDFLARE_TOKEN_TEMPLATE.map((row) => row.key);
      expect(keysOf(["deploy", "ingress"])).toEqual(all);
      expect(cloudflareTokenTemplateUrl(["deploy", "ingress"])).toBe(
        cloudflareTokenTemplateUrl(),
      );
    });

    it("probes exactly the rows each capability asks for", () => {
      for (const capability of ["deploy", "ingress"] as const) {
        const probed = CLOUDFLARE_TOKEN_TEMPLATE.filter(
          (row) => row.probe && row.capabilities.includes(capability),
        )
          .map((row) => row.probe)
          .sort((a, b) => String(a).localeCompare(String(b)));
        expect(
          [...HostCloudflareService.CAPABILITY_PROBES[capability]].sort(),
        ).toEqual(probed);
      }
    });
  });
});
