import type { CreateAudit } from "alepha/api/audits";
import type { UserAccountToken } from "alepha/security";

/**
 * Identity fields copied onto an audit row from the caller's token.
 *
 * `email` and `realm` are optional on `UserAccountToken`, so this hands back
 * what is present rather than asserting a shape.
 */
export const auditActor = (
  user: UserAccountToken | undefined,
): {
  userId?: string;
  userEmail?: string;
  userRealm?: string;
} => {
  if (!user) return {};
  return {
    userId: user.id,
    userEmail: user.email,
    userRealm: user.realm,
  };
};

/**
 * The project scope pair a project-layer audit row carries.
 *
 * Both halves together, never one: every project-layer index leads on the
 * pair, so a `scopeId` without a `scopeType` misses every scoped query.
 */
export const auditScope = (
  projectId: number,
): { scopeType: string; scopeId: string } => ({
  scopeType: "project",
  scopeId: String(projectId),
});

/**
 * Build the standard project-scoped resource audit payload (actor, scope,
 * resourceType/resourceId, description, and optional metadata).
 */
export const auditResource = (
  kind: string,
  value: { projectId: number; shortId: number; title: string },
  user: UserAccountToken | undefined,
  metadata?: Record<string, unknown>,
): Omit<CreateAudit, "type" | "action"> => ({
  ...auditActor(user),
  ...auditScope(value.projectId),
  resourceType: kind,
  resourceId: String(value.shortId),
  description: value.title,
  ...(metadata ? { metadata } : {}),
});
