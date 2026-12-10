import { AiChat, type AiChatSuggestion } from "@alepha/ui/ai";
import { ChatAgentAvatar, useChatToolSummary } from "@lore/chat/web";
import {
  assistantAskAtom,
  AssistantSuggestionRegistry,
  currentProjectAtom,
  type I18n,
  LoreLogoAnimated,
  sidePanelAtom,
} from "@lore/core/web";
import { useAlepha, useInject, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouterState } from "alepha/react/router";
import { useEffect, useRef } from "react";

import AssistantAgentPicker from "./AssistantAgentPicker.tsx";
import { assistantConfirmCard } from "./assistantConfirmCard.ts";
import AssistantHeaderButton from "./AssistantHeaderButton.tsx";
import {
  assistantActivityAtom,
  assistantOpenAtom,
} from "./assistantOpenAtom.ts";
import AssistantReply from "./AssistantReply.tsx";
import AssistantWelcome from "./AssistantWelcome.tsx";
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
 * `listening` mood, her name and a short line, centred above the page's
 * prompts (#Q4883). Nothing renders
 * until the server says the assistant answers, nor outside a project
 * (#Q3235): project pages only, for now.
 *
 * The header picks who answers (#Q4827): Lore, or one of the project's chat
 * agents, which a turn then runs as (its playbook, model and memory, the
 * server's `LoreAiController.overrides`), with its name and picture in the
 * header and no suggested prompts. The pick is remembered per project in
 * this browser, and a new pick is a new conversation in the same card.
 * A page may ask Lore something through `assistantAskAtom` (#Q4845): the
 * panel opens, Lore answers, in a new conversation. A new conversation
 * with an agent opens on the same centred welcome: its avatar, its name
 * and a short line (#Q4883, after #Q4844 took the large hero away).
 */
const AssistantPanel = () => {
  const { tr } = useI18n<I18n, "en">();
  // Only for a reader who may chat (#Q4783).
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

  // A page asks through core's atom (#Q4845): it reads here whether the
  // assistant answers this reader, and leaves a request Lore answers, in a
  // new conversation in the panel, opened for it.
  const alepha = useAlepha();
  const [ask] = useStore(assistantAskAtom);
  const available = enabled && project?.id !== undefined;
  useEffect(() => {
    const current = alepha.store.get(assistantAskAtom);
    if (current.available !== available) {
      alepha.store.set(assistantAskAtom, { ...current, available });
    }
  }, [available]);
  const request = ask.request;
  useEffect(() => {
    if (!request || !available) return;
    // Lore answers, pinned even while the agents still load: a remembered
    // agent showing up later would change the persona and cut the turn.
    select(undefined);
    setOpen(true);
  }, [request?.id, available]);

  // A conversation belongs to its project (#Q4884): another project closes
  // the panel, and the chat's `scope` below starts the next one afresh.
  const projectId = project?.id;
  const shownProject = useRef(projectId);
  useEffect(() => {
    // The last project it was shown in, kept across a page outside any
    // project (where it renders nothing), so A, then Home, then B closes.
    if (projectId === undefined) return;
    const previous = shownProject.current;
    shownProject.current = projectId;
    if (previous !== undefined && previous !== projectId) setOpen(false);
  }, [projectId]);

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
      // A new agent is a new conversation, in the same card (#Q4844): no
      // remount, so it stays where it was dragged, and full screen.
      mode="floating"
      assistant="lore"
      persona={agent?.id}
      // The project the conversation belongs to: the history lists this
      // project's conversations with the picked agent (or Lore) only.
      scope={String(project.id)}
      open={open}
      onOpenChange={setOpen}
      minimizable={false}
      closeTarget={() =>
        document.querySelector(
          `[data-testid="${AssistantHeaderButton.TEST_ID}"]`,
        )
      }
      onActivityChange={(activity) => {
        setActivity(activity);
        // A page offers no request while a turn runs or waits (#Q4845).
        const busy = activity === "running" || activity === "waiting";
        const current = alepha.store.get(assistantAskAtom);
        if ((current.busy ?? false) !== busy) {
          alepha.store.set(assistantAskAtom, { ...current, busy });
        }
      }}
      // Sent once Lore answers: a request never goes to an agent.
      request={agent ? undefined : request}
      onRequestSent={(sent) => {
        const current = alepha.store.get(assistantAskAtom);
        if (current.request?.id === sent.id) {
          alepha.store.set(assistantAskAtom, {
            available: current.available,
            ...(current.busy !== undefined ? { busy: current.busy } : {}),
          });
        }
      }}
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
      // A new conversation opens on a centred welcome (#Q4883): who
      // answers, their name and a short line, Lore on her listening
      // portrait and an agent on its avatar, laid out alike.
      emptyCentered
      emptyHero={
        agent ? (
          <AssistantWelcome
            testId="assistant-agent-welcome"
            portrait={
              <ChatAgentAvatar
                name={agent.name}
                avatarId={agent.avatarId}
                className="size-16 rounded-xl text-xl"
              />
            }
            name={agent.name}
            message={tr("assistant.welcome", { args: [agent.name] })}
          />
        ) : (
          <AssistantWelcome
            testId="assistant-lore-welcome"
            portrait={
              <span className="flex" data-testid="assistant-listening">
                <LoreLogoAnimated mood="listening" className="size-36" />
              </span>
            }
            name={tr("assistant.title")}
            message={tr("assistant.welcome", { args: [tr("assistant.title")] })}
          />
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
