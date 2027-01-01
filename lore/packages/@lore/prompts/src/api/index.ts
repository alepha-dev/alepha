import { LoreCoreApi } from "@lore/core/api";
import { $module } from "alepha";

import { AgentRunController } from "./controllers/AgentRunController.ts";
import { AgentsReportsController } from "./controllers/AgentsReportsController.ts";
import { JobPingController } from "./controllers/JobPingController.ts";
import { PromptController } from "./controllers/PromptController.ts";
import { JobPingNotifications } from "./notifications/JobPingNotifications.ts";
import { AgentJobProjectEvents } from "./services/AgentJobProjectEvents.ts";
import { AgentJobService } from "./services/AgentJobService.ts";
import { AgentRunPreamble } from "./services/AgentRunPreamble.ts";
import { AgentRunService } from "./services/AgentRunService.ts";
import { AgentsReportsOverview } from "./services/AgentsReportsOverview.ts";
import { ContextLimitContinuation } from "./services/ContextLimitContinuation.ts";
import { JobPingService } from "./services/JobPingService.ts";
import { ProjectAgentsReportService } from "./services/ProjectAgentsReportService.ts";
import { PromptJobSessionBridge } from "./services/PromptJobSessionBridge.ts";
import { PromptMachinePins } from "./services/PromptMachinePins.ts";
import { PromptMerge } from "./services/PromptMerge.ts";
import { PromptReplyChat } from "./services/PromptReplyChat.ts";
import { PromptReplyMail } from "./services/PromptReplyMail.ts";
import { PromptRunService } from "./services/PromptRunService.ts";
import { PromptsDashboardMetrics } from "./services/PromptsDashboardMetrics.ts";
import { PromptService } from "./services/PromptService.ts";
import { PromptTriggers } from "./services/PromptTriggers.ts";
import { RunningJobsMetric } from "./services/RunningJobsMetric.ts";
import { ShadowedPrompts } from "./services/ShadowedPrompts.ts";

/**
 * The server half of `@lore/prompts` (#E175): the prompt engine, its
 * triggers, the start of agent jobs and the agent hosts they run on.
 *
 * It depends on `@lore/core` only, and nothing imports it: Plan, Ship and
 * Requirements contribute prompts through core's contract
 * (`PromptRegistry`, `AgentJobs`), which this package fills. The jobs
 * themselves (`host_jobs`, `HostJobs`) stay core's.
 *
 * Registered by `apps/lore/src/main.server.ts`, after every entry-level
 * substitution.
 *
 * @module
 */
export const LorePromptsApi = $module({
  name: "lore.prompts.api",
  imports: [LoreCoreApi],
  services: [
    // Untrusted input in an agent's prompt (#Q3987), and the run's preamble.
    AgentRunPreamble,
    // The runner of core's `AgentJobs` port: registers itself on it.
    AgentJobService,
    // Prompts (#E174): the project's own, rendered and run.
    PromptService,
    PromptRunService,
    PromptController,
    // Free text run on the Agent host (#Q4674).
    AgentRunService,
    AgentRunController,
    // A job that ends tells its subscribers (#Q4276).
    AgentJobProjectEvents,
    // One member told once of one job's end (#Q5897).
    JobPingNotifications,
    JobPingService,
    JobPingController,
    // A machine a project lost unpins its prompts (#Q4652); nothing
    // injects it.
    PromptMachinePins,
    // A prompt's triggers (#Q4277): events, schedule, check, ceilings.
    PromptTriggers,
    // Automatic fresh-session continuation on context-size cutoffs (#Q4982).
    ContextLimitContinuation,
    // A member arg emails the run's reply (#Q4278).
    PromptReplyMail,
    // A room arg posts the run's reply into chat (#Q4900).
    PromptReplyChat,
    // Prompts move with a merged project (#Q4274); nothing injects it.
    PromptMerge,
    // A built-in that takes a custom prompt's name (#Q6878); nothing injects
    // it.
    ShadowedPrompts,
    // A host the project lost unpins its prompts (#Q4652); nothing injects it.
    // The Running jobs dashboard card (#Q4342): its catalogue entry, its rows.
    PromptsDashboardMetrics,
    RunningJobsMetric,
    // Reports > Agents (#Q5977).
    ProjectAgentsReportService,
    AgentsReportsController,
    AgentsReportsOverview,
    // Steering permission & reply-to-resume bridge for `Job` sessions (#E236, #Q5598).
    PromptJobSessionBridge,
  ],
});

export { AgentHostController, AgentHostService } from "@lore/core/api";
export { AgentsReportsController } from "./controllers/AgentsReportsController.ts";
export { AgentRunController } from "./controllers/AgentRunController.ts";
export { PromptController } from "./controllers/PromptController.ts";
export { JobPingController } from "./controllers/JobPingController.ts";
export { type JobPing, jobPings } from "./entities/jobPings.ts";
export { JobPingNotifications } from "./notifications/JobPingNotifications.ts";
export { JobPingService } from "./services/JobPingService.ts";
export { type PromptQueueEntry, promptQueue } from "./entities/promptQueue.ts";
export { type Prompt, prompts } from "./entities/prompts.ts";
export { PromptRulesError } from "./errors/PromptRulesError.ts";
export { AgentJobProjectEvents } from "./services/AgentJobProjectEvents.ts";
export { PromptMachinePins } from "./services/PromptMachinePins.ts";
export { AgentJobService } from "./services/AgentJobService.ts";
export { AgentRunPreamble } from "./services/AgentRunPreamble.ts";
export { AgentRunService } from "./services/AgentRunService.ts";
export { ContextLimitContinuation } from "./services/ContextLimitContinuation.ts";
export { PromptMerge } from "./services/PromptMerge.ts";
export { PromptReplyChat } from "./services/PromptReplyChat.ts";
export { PromptReplyMail } from "./services/PromptReplyMail.ts";
export {
  type PromptRunBody,
  type PromptRunOutcome,
  PromptRunService,
} from "./services/PromptRunService.ts";
export { PromptsDashboardMetrics } from "./services/PromptsDashboardMetrics.ts";
export { PromptService } from "./services/PromptService.ts";
export { PromptTriggers } from "./services/PromptTriggers.ts";
export { RunningJobsMetric } from "./services/RunningJobsMetric.ts";
export { ShadowedPrompts } from "./services/ShadowedPrompts.ts";
export { PromptJobSessionBridge } from "./services/PromptJobSessionBridge.ts";
