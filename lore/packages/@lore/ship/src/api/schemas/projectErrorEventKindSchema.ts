import { type Infer, z } from "alepha";

/**
 * What changed an error's triage state (#E185): one entry of its thread per
 * change, whoever or whatever made it.
 *
 * By a member (the event carries an actor):
 * - `trusted`, `untrusted`: an agent may read the error from now on, or no
 *   longer may;
 * - `resolved`;
 * - `reopened`: from resolved, or from the quest it was linked to (#Q6509);
 * - `forwarded`: to a quest created for it;
 * - `linked`: to a quest already filed.
 *
 * By Lore itself (no actor):
 * - `handed_back`: its quest was deleted, the error is open again;
 * - `run_resolved`, `run_reopened`: a passing run of its use case resolved
 *   it, the next failing run reopened it;
 * - `monitor_resolved`, `monitor_reopened`: its monitor recovered, then went
 *   down again;
 * - `sigil_reopened`: its app reported it again after it was resolved
 *   (#Q5198);
 * - `deploy_resolved`: its linked fix quest went live across every reporting
 *   instance and stayed quiet for the project's window (#Q5388);
 * - `deploy_regressed`: the error recurred on a live reporting instance after
 *   its linked fix quest was deployed (#Q5388).
 *
 * A server error trusted on arrival has no event: its trust is as old as
 * the error. The one event written on the ingest path is `sigil_reopened`,
 * and only for the rare batch that reopens an error.
 */
export const projectErrorEventKindSchema = z.enum([
  "trusted",
  "untrusted",
  "resolved",
  "reopened",
  "forwarded",
  "linked",
  "handed_back",
  "run_resolved",
  "run_reopened",
  "monitor_resolved",
  "monitor_reopened",
  "sigil_reopened",
  "deploy_resolved",
  "deploy_regressed",
]);

export type ProjectErrorEventKind = Infer<typeof projectErrorEventKindSchema>;
