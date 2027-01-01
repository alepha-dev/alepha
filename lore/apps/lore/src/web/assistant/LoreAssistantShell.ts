import { BotUiRegistry } from "@lore/chat/web";
import {
  canInProject,
  CardBlockViewRegistry,
  hasCapability,
  JobChildCardRegistry,
  ProjectShellRegistry,
  ShellExtensionRegistry,
} from "@lore/core/web";
import { $inject } from "alepha";
import { Bot, BotMessageSquare } from "lucide-react";

import AgentsSidebar from "./AgentsSidebar.tsx";
import { assistantConfirmCard } from "./assistantConfirmCard.ts";
import AssistantHeaderButton from "./AssistantHeaderButton.tsx";
import {
  assistantActivityAtom,
  assistantStatusAtom,
  isAgentsRoute,
} from "./assistantOpenAtom.ts";
import AssistantPanel from "./AssistantPanel.tsx";
import CardDiffBlockView from "./cards/CardDiffBlockView.tsx";
import { useJobAskCards } from "./cards/useJobAskCards.tsx";
import { useJobCommandCards } from "./cards/useJobCommandCards.tsx";
import { useJobDiffCards } from "./cards/useJobDiffCards.tsx";
import { useJobLoreCards } from "./cards/useJobLoreCards.tsx";
import { useJobPlanCards } from "./cards/useJobPlanCards.tsx";
import { useJobRunCards } from "./cards/useJobRunCards.tsx";
import { useJobSummaryCards } from "./cards/useJobSummaryCards.tsx";
import { useJobTestsCards } from "./cards/useJobTestsCards.tsx";
import JobCiFeed from "./live/JobCiFeed.tsx";
import JobLiveFeed from "./live/JobLiveFeed.tsx";
import { useAssistantToolLabel } from "./useAssistantToolLabel.ts";

/**
 * Puts the assistant in Lore's chrome (#Q3211, #Q5579): its toggle in the
 * header cluster, its root runtime & floating panel, and the Agents sidebar
 * mode registered in `ProjectShellRegistry`. Core renders all three through
 * registries and names none of them.
 */
export class LoreAssistantShell {
  protected readonly shell = $inject(ShellExtensionRegistry);
  protected readonly projectShell = $inject(ProjectShellRegistry);
  protected readonly bots = $inject(BotUiRegistry);
  protected readonly cardBlocks = $inject(CardBlockViewRegistry);
  protected readonly jobChildCards = $inject(JobChildCardRegistry);

  constructor() {
    this.shell.registerHeaderAction({
      key: "assistant",
      component: AssistantHeaderButton,
    });
    this.shell.registerOverlay({ key: "assistant", component: AssistantPanel });
    this.shell.registerOverlay({ key: "job-live", component: JobLiveFeed });
    this.shell.registerOverlay({ key: "job-ci", component: JobCiFeed });
    this.projectShell.registerMode({
      key: "agents",
      labelKey: "project.mode.agents",
      icon: Bot,
      order: 20,
      // New session, whatever session was open last (#Q6855). Bare
      // `/sessions` still opens the newest one.
      landingRoute: "projectAgentNew",
      entersOnLanding: true,
      activeOn: isAgentsRoute,
      reads: [assistantStatusAtom, assistantActivityAtom],
      enabled: (project, context) => {
        const status = context.get(assistantStatusAtom);
        const sameProject = status?.projectId === project.id;
        const chatAllowed =
          canInProject(project, "project:read") &&
          sameProject &&
          status.allowed;
        const jobsAllowed =
          hasCapability(project, "prompts") &&
          canInProject(project, "machine:read") &&
          (!sameProject || status.jobsAllowed !== false);
        return chatAllowed || jobsAllowed;
      },
      dot: (context) => {
        const activity = context.get(assistantActivityAtom);
        if (activity === "waiting") return "waiting";
        if (activity === "running") return "running";
        if (activity === "unread") return "unread";
        return undefined;
      },
      sidebar: AgentsSidebar,
    });
    // New session (#Q6095), where a bot answers this reader.
    this.projectShell.registerCreate({
      key: "session",
      order: 15,
      primary: true,
      labelKey: "assistant.newSession",
      icon: BotMessageSquare,
      route: "projectAgentNew",
      reads: [assistantStatusAtom],
      enabled: (project, context) => {
        const status = context.get(assistantStatusAtom);
        return (
          canInProject(project, "project:read") &&
          status?.projectId === project.id &&
          status.enabled &&
          status.allowed
        );
      },
    });
    // `@lore` in a chat room shows the dock's own tool labels and write
    // cards (#Q3956): drawn once, in the app, and lent to chat.
    this.bots.register({
      card: assistantConfirmCard,
      useToolLabel: useAssistantToolLabel,
    });
    // A card's diff block is drawn by the job diff card (#E249).
    this.cardBlocks.register({ diff: CardDiffBlockView });
    // A job session's tool calls drawn as cards under their step (#E245).
    this.jobChildCards.register({
      key: "ask",
      order: 17,
      useCards: useJobAskCards,
    });
    this.jobChildCards.register({
      key: "plan",
      order: 18,
      useCards: useJobPlanCards,
    });
    this.jobChildCards.register({
      key: "diff",
      order: 19,
      useCards: useJobDiffCards,
    });
    // A command that says how far it is, above what is read from its output.
    this.jobChildCards.register({
      key: "run",
      order: 16,
      useCards: useJobRunCards,
    });
    this.jobChildCards.register({
      key: "command",
      order: 20,
      useCards: useJobCommandCards,
    });
    this.jobChildCards.register({
      key: "lore",
      order: 22,
      // A quest filed in a plain conversation is a card too (#Q6592).
      conversations: true,
      useCards: useJobLoreCards,
    });
    this.jobChildCards.register({
      key: "tests",
      order: 21,
      useCards: useJobTestsCards,
    });
    // The Job done card, after every other card (#Q5809).
    this.jobChildCards.register({
      key: "summary",
      order: 90,
      useCards: useJobSummaryCards,
    });
  }
}
