import type { CiRunEvent } from "../../../../../../api/schemas/ciRunValues.ts";

/**
 * What a pipeline declares it runs on, in the order the screens list it.
 */
export const CI_PIPELINE_TRIGGERS = [
  "pull_request",
  "push",
  "tag",
  "schedule",
  "dispatch",
] as const;

export type CiPipelineTrigger = (typeof CI_PIPELINE_TRIGGERS)[number];

/**
 * The dictionary key naming a trigger or the event a run came from.
 */
export const CI_TRIGGER_LABEL_KEYS = {
  pull_request: "code.ci.trigger.pullRequest",
  push: "code.ci.trigger.push",
  tag: "code.ci.trigger.tag",
  schedule: "code.ci.trigger.schedule",
  dispatch: "code.ci.trigger.dispatch",
  child: "code.ci.trigger.child",
} as const satisfies Record<CiRunEvent, string>;
