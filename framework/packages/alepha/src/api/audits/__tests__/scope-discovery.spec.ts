import { $module, Alepha } from "alepha";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { describe, it } from "vitest";

import { AdminAuditController } from "../controllers/AdminAuditController.ts";
import { $audit, AlephaApiAudits } from "../index.ts";
import { AuditService } from "../services/AuditService.ts";

class AppLayerAudits {
  session = $audit({
    type: "session",
    description: "App-layer session events",
    actions: ["login", "logout"],
  });
}

class ProjectAudits {
  project = $audit({
    type: "project",
    scope: "project",
    description: "Project lifecycle (mixed app-layer and scoped writes)",
    actions: ["create", "update"],
  });

  task = $audit({
    type: "task",
    scope: "project",
    description: "Project tasks",
    actions: ["create", "close"],
  });
}

class BillingAudits {
  invoice = $audit({
    type: "invoice",
    scope: "billing",
    description: "Billing invoices",
    actions: ["issue", "void"],
  });
}

const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
  })
    .with(AlephaOrm)
    .with(AlephaServer)
    .with(AlephaSecurity)
    .with(AlephaApiAudits)
    .with(
      $module({
        name: "test.audits.scope",
        services: [AppLayerAudits, ProjectAudits, BillingAudits],
      }),
    );

  const audits = alepha.inject(AuditService);
  const admin = alepha.inject(AdminAuditController);
  const projectAudits = alepha.inject(ProjectAudits);
  await alepha.start();
  return { alepha, audits, admin, projectAudits };
};

describe("$audit discovery scope metadata (#Q5455)", () => {
  it("filters getRegisteredTypes and getDistinctActions by scope without affecting unfiltered calls", async ({
    expect,
  }) => {
    const { alepha, audits } = await setup();

    const allTypes = audits.getRegisteredTypes();
    expect(allTypes.map((t) => t.type).sort()).toEqual([
      "invoice",
      "project",
      "session",
      "task",
    ]);

    const projectTypes = audits.getRegisteredTypes({ scope: "project" });
    expect(projectTypes.map((t) => ({ type: t.type, scope: t.scope }))).toEqual(
      [
        { type: "project", scope: "project" },
        { type: "task", scope: "project" },
      ],
    );

    expect(audits.getDistinctActions({ scope: "project" })).toEqual([
      { type: "project", action: "create" },
      { type: "project", action: "update" },
      { type: "task", action: "close" },
      { type: "task", action: "create" },
    ]);

    expect(audits.getDistinctActions({ scope: "billing" })).toEqual([
      { type: "invoice", action: "issue" },
      { type: "invoice", action: "void" },
    ]);

    expect(audits.getDistinctActions({ scope: "unknown" })).toEqual([]);

    await alepha.stop();
  });

  it("exposes optional ?scope filtering and scope metadata on AdminAuditController", async ({
    expect,
  }) => {
    const { alepha, admin } = await setup();
    const user = {
      id: "11111111-1111-4111-8111-111111111111",
      roles: ["admin"],
    };

    const projectTypes = await admin.getTypes(
      { query: { scope: "project" } },
      { user },
    );
    expect(projectTypes.map((t) => ({ type: t.type, scope: t.scope }))).toEqual(
      [
        { type: "project", scope: "project" },
        { type: "task", scope: "project" },
      ],
    );

    const projectActions = await admin.getAuditActions(
      { query: { scope: "project" } },
      { user },
    );
    expect(projectActions).toEqual([
      { type: "project", action: "create" },
      { type: "project", action: "update" },
      { type: "task", action: "close" },
      { type: "task", action: "create" },
    ]);

    const allActions = await admin.getAuditActions({ query: {} }, { user });
    expect(allActions.map((a) => `${a.type}:${a.action}`)).toContain(
      "session:login",
    );
    expect(allActions.map((a) => `${a.type}:${a.action}`)).toContain(
      "invoice:issue",
    );

    await alepha.stop();
  });

  it("is discovery metadata only and never auto-stamps scopeType on write", async ({
    expect,
  }) => {
    const { alepha, audits, projectAudits } = await setup();

    // App-layer write on a type declared with `scope: "project"`: must stay
    // unscoped (no orphan `scopeType` without `scopeId`).
    await projectAudits.project.logSuccess("create", {
      resourceType: "project",
      resourceId: "42",
      description: "Created project",
    });

    // Scoped write on the same type: carries explicit `scopeType` + `scopeId`.
    await projectAudits.project.logSuccess("update", {
      scopeType: "project",
      scopeId: "42",
      resourceType: "project",
      resourceId: "42",
      description: "Updated project",
    });

    const rows = await audits.find({ type: "project", sort: "action" });
    expect(rows.content).toHaveLength(2);
    const created = rows.content.find((r) => r.action === "create")!;
    const updated = rows.content.find((r) => r.action === "update")!;

    expect(created.scopeType).toBeUndefined();
    expect(created.scopeId).toBeUndefined();
    expect(updated.scopeType).toBe("project");
    expect(updated.scopeId).toBe("42");

    await alepha.stop();
  });
});
