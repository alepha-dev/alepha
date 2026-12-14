import type { Infer } from "alepha";
import { z } from "alepha";

/**
 * Audit severity levels for categorizing events.
 *
 * No default here: the entity's column carries its own, and a schema shared
 * by the query and the create body must not invent a value. A default on it
 * turned an absent `severity` into `info` in every audit list query, which
 * hid every failed audit (they default to `warning`), and overrode that
 * failure default on an audit created over HTTP.
 */
export const auditSeveritySchema = z
  .enum(["info", "warning", "critical"])
  .describe("Severity level of the audit event");

export type AuditSeverity = Infer<typeof auditSeveritySchema>;
