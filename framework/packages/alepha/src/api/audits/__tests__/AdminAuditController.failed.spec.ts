import { Alepha } from "alepha";
import {
  NodeSqliteProvider,
  DatabaseProvider,
  nodeSqliteOptions,
} from "alepha/orm";
import { $issuer, AlephaSecurity } from "alepha/security";
import { describe, it } from "vitest";

import { AdminAuditController } from "../controllers/AdminAuditController.ts";
import { AlephaApiAudits } from "../index.ts";
import { auditQuerySchema } from "../schemas/auditQuerySchema.ts";
import { AuditService } from "../services/AuditService.ts";

class TestApp {
  issuer = $issuer({
    secret: "test-secret",
    roles: [{ name: "admin", permissions: [{ name: "*" }] }],
  });
}

const admin = { id: "00000000-0000-4000-8000-000000000001", roles: ["admin"] };

describe("the audit list and failed audits", () => {
  it("reads no severity the query did not carry", ({ expect }) => {
    expect(auditQuerySchema.parse({}).severity).toBeUndefined();
  });

  it("lists every failed audit, whatever its severity, when the query names no severity", async ({
    expect,
  }) => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with({ provide: DatabaseProvider, use: NodeSqliteProvider })
      .with(AlephaSecurity)
      .with(AlephaApiAudits)
      .with(TestApp);
    alepha.store.mut(nodeSqliteOptions, (old) => ({
      ...old,
      path: "sqlite://:memory:",
    }));
    const controller = alepha.inject(AdminAuditController);
    const audits = alepha.inject(AuditService);
    await alepha.start();
    try {
      // A failure defaults to `warning`; one says `critical`.
      await audits.create({ type: "auth", action: "login", success: false });
      await audits.create({
        type: "auth",
        action: "login",
        success: false,
        severity: "critical",
      });
      await audits.create({ type: "auth", action: "login" });

      const failed = await controller.findAudits.run(
        { query: { success: false } },
        { user: admin },
      );
      expect(failed.page.totalElements).toBe(2);
      const all = await controller.findAudits.run(
        { query: {} },
        { user: admin },
      );
      expect(all.page.totalElements).toBe(3);
      const warnings = await controller.findAudits.run(
        { query: { severity: "warning" } },
        { user: admin },
      );
      expect(warnings.page.totalElements).toBe(1);
    } finally {
      await alepha.stop();
    }
  });
});
