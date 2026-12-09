import { AiChat, type AiChatSuggestion } from "@alepha/ui/ai";
import { ChatAgentAvatar, useChatToolSummary } from "@lore/chat/web";
import {
  AssistantSuggestionRegistry,
  currentProjectAtom,
  type I18n,
  LoreLogoAnimated,
  sidePanelAtom,
} from "@lore/core/web";
import { useInject, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouterState } from "alepha/react/router";
import { useEffect } from "react";

import AssistantAgentPicker from "./AssistantAgentPicker.tsx";
import { assistantConfirmCard } from "./assistantConfirmCard.ts";
import AssistantHeaderButton from "./AssistantHeaderButton.tsx";
import {
  assistantActivityAtom,
  assistantOpenAtom,
} from "./assistantOpenAtom.ts";
import AssistantReply from "./AssistantReply.tsx";
import { useAssistantAgents } from "./useAssistantAgents.ts";
import { useAssistantInvalidates } from "./useAssistantInvalidates.ts";
import { useAssistantStatus } from "./useAssistantStatus.ts";
import { useAssistantToolLabel } from "./useAssistantToolLabel.ts";

/**
 * Lore's assistant (#Q3211), mounted once at the layout's root through
 * core's `ShellExtensionRegistry`, so the conversation outlives every page.
 *
 * A card floating over the page's bottom corner (`AiChat`'s `floating`
 * mode, #Q4269, the owner's call over the dock): the page under it stays
 * usable, it moves by its header, and it expands to full screen or closes.
 * No minimize and no pill, no help link (#Q4563): closing fades the card
 * out (#Q4568), gives the focus to the header's chat button, and never
 * stops a turn, and that button
 * says what the closed conversation is doing (`assistantActivityAtom`).
 *
 * It is Lore talking, as `@lore` is in Chat (#Q4562): the header says
 * "Lore" beside her animated portrait, with no model named (the operator
 * picks it, the reader need not know), and a new conversation opens on her
 * `listening` mood above the page's prompts. Nothing renders
 * until the server says the assistant answers, nor outside a project
 * (#Q3235): project pages only, for now.
 *
 * The header picks who answers (#Q4827): Lore, or one of the project's chat
 * agents, which a turn then runs as (its playbook, model and memory, the
 * server's `LoreAiController.overrides`), with its name and picture in the
 * header and no suggested prompts. The pick is remembered per project in
 * this browser, and a new pick is a new conversation.
 */
const AssistantPanel = () => {
  const { tr } = useI18n<I18n, "en">();
  // Only for a reader who may chat (#Q4783): a guest's button is off.
  const { allowed: enabled } = useAssistantStatus();
  const [open, setOpen] = useStore(assistantOpenAtom);
  const [, setActivity] = useStore(assistantActivityAtom);
  const [project] = useStore(currentProjectAtom);
  const toolLabel = useAssistantToolLabel();
  // The rooms' summary, so a run reads the same in the panel (#Q4212).
  const toolSummary = useChatToolSummary();
  const refresh = useAssistantInvalidates();
  const registry = useInject(AssistantSuggestionRegistry);
  const routerState = useRouterState();
  const [side] = useStore(sidePanelAtom);
  const { agents, selected: agent, select } = useAssistantAgents();

  // One panel on the right at a time (#Q4515): a job watched from the
  // header's jobs list takes it, and the assistant gives it up.
  useEffect(() => {
    if (open && side?.panel && side.panel !== "assistant") setOpen(false);
  }, [side?.panel]);

  if (!enabled || project?.id === undefined) {
    return null;
  }

  // The open page's own prompts (#Q3585), registered by the module that owns
  // it; a page nobody registered keeps the generic three.
  const keys = registry.suggestionsFor(
    (routerState.layers ?? []).flatMap((layer) =>
      layer.route?.name ? [layer.route.name] : [],
    ),
  ) ?? [
    "assistant.suggest.open",
    "assistant.suggest.epic",
    "assistant.suggest.file",
  ];
  // A project's agent has its own playbook: no page prompts for it.
  const suggestions: AiChatSuggestion[] = agent
    ? []
    : keys.map((key) => ({
        // A registered key is a plain string; the catalogue has every one.
        label: tr(key as Parameters<typeof tr>[0]),
      }));

  return (
    <AiChat
      // A new agent is a new conversation.
      key={agent?.id ?? "lore"}
      mode="floating"
      assistant="lore"
      persona={agent?.id}
      open={open}
      onOpenChange={setOpen}
      minimizable={false}
      closeTarget={() =>
        document.querySelector(
          `[data-testid="${AssistantHeaderButton.TEST_ID}"]`,
        )
      }
      onActivityChange={setActivity}
      title={agent?.name ?? tr("assistant.title")}
      headerActions={
        agents.length > 0 ? (
          <AssistantAgentPicker
            agents={agents}
            selected={agent}
            onSelect={select}
          />
        ) : undefined
      }
      icon={
        agent ? (
          <ChatAgentAvatar
            name={agent.name}
            avatarId={agent.avatarId}
            className="size-6 rounded-[6px]"
          />
        ) : (
          // Her portrait's canvas lies over the slot, 1.8 times its side, so
          // her wings are drawn whole past it, as `ChatAgentAvatar` lays it.
          <span
            aria-hidden
            className="relative inline-block size-6 shrink-0"
            data-testid="assistant-portrait"
          >
            <LoreLogoAnimated
              portrait
              className="pointer-events-none absolute -inset-[40%] size-[180%]"
            />
          </span>
        )
      }
      emptyHero={
        agent ? (
          <div
            aria-hidden
            className="flex justify-center pb-2"
            data-testid="assistant-agent-hero"
          >
            <ChatAgentAvatar
              name={agent.name}
              avatarId={agent.avatarId}
              className="size-20 rounded-[18px]"
            />
          </div>
        ) : (
          <div
            aria-hidden
            className="flex justify-center pb-2"
            data-testid="assistant-listening"
          >
            <LoreLogoAnimated mood="listening" className="size-44" />
          </div>
        )
      }
      placeholder={
        agent
          ? tr("assistant.placeholderAgent", { args: [agent.name] })
          : tr("assistant.placeholder")
      }
      suggestions={suggestions}
      toolLabel={toolLabel}
      toolSummary={toolSummary}
      confirmCard={assistantConfirmCard}
      invalidates={refresh.invalidates}
      onToolsRan={refresh.onToolsRan}
      // A reply reads as a chat message does (#Q4569): references are
      // links with their hover card, through `LoreViewer`.
      renderContent={(content) => (
        <AssistantReply
          content={content}
          projectId={project.id}
          projectSlug={project.slug}
        />
      )}
    />
  );
};

export default AssistantPanel;
