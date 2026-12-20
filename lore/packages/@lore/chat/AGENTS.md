# AGENTS.md: @lore/chat

**Chat** (#E161, design folio #F1528): project rooms, where members talk to each other and to bots. The fifth capability, `chat`, chosen in the project creation wizard and switched in Settings. It imports `@lore/core` only (`check:conventions`, `scripts/conventions/lore-package-graph.ts`). Read the repository's `AGENTS.md` first, then `packages/@lore/core/AGENTS.md`.

## Bot, not agent

**A Bot is who you talk to; an Agent is what runs it.** A **Bot** is a project-level identity (`@lore`, `@job`, or a custom `@handle`) with a pre-prompt, a memory, a tool subset and an avatar: the `bots` table, `BotController` (`/projects/:projectId/bots*`), `BotService`, `BotEngine`, `BotRunner`, `BotMemoryService`, the `bot_*` MCP tools, `lore bot`, the `bot:manage` permission, `BotUiRegistry`, `BotAvatar`, `BotMark`, `BotAnswer`, `BotTrace`, `BotCard`. An **Agent** is the AI CLI or runtime (Claude Code, Copilot, Antigravity), and the agent accounts, Agent hosts and agent jobs around it. Every string or symbol that names the identity says Bot; every one that names the runtime, the account, the host or the job says Agent. Agents mode keeps its name: it is where agents work. "bot" elsewhere (a GitHub App's `[bot]` identity, crawler traffic in Insights) is another domain.

What deliberately kept the old word (#Q5697's rename): the storage bucket literal `"chat-agent-avatars"` (a stored identifier), the prompt reply API (`prompts.chatAgent`, `listPromptChatAgents`, `chat_agent` on `prompt_update`), `job_keys.chatAgentId`, the `agentId` / `agent` columns of chat messages and mentions and the wire fields of message resources (`agentId`, `agentName`, `agent`), the `/projects/:projectId/chat/assistant/*` routes and `assistantAgentIdSchema`, core's `ChatRoomPosts` / `ChatRoomAgentOption` port, and every historical migration.

## Layout

`src/api` (module `LoreChatApi`), `src/mcp` (`LoreChatMcp`), `src/web` (`LoreChatWeb`, which injects `ChatRouter` and `ChatShell` from `register()`), `src/schemas`. Strings live in core's locales, like every package's.

## Routes

| Path                          | Route name            | Page (lazy)                                |
| ----------------------------- | --------------------- | ------------------------------------------ |
| `/:projectSlug/chat`          | `projectChat`         | `components/ChatPage.tsx`                  |
| `/:projectSlug/chat/:room`    | `projectChatRoom`     | `components/ChatPage.tsx`                  |
| `/:projectSlug/settings/bots` | `projectSettingsBots` | `components/settings/BotsSettingsPage.tsx` |

The two chat pages 404 when the project has chat off or the rank lacks `chat:read`. Settings > Bots does not depend on Chat (#Q5697): it is listed to every member (`project:read`) while the project can run bots (`available()`: an Agent host, and a usable agent account or an agent signed in on the host), and 404s otherwise. A room is named in the URL by its name, unique in its project; with none, a wide screen opens `general` and a phone shows the room list.

## The room list

One order for the whole project (`chat_rooms.position`): a rank with `chat:manage` drags a room, or moves it from the keyboard, as the project dock is reordered (`ProjectRail`), and `reorderChatRooms` stores every listed room's index. Rooms never placed follow, oldest first. Nothing said in a room moves it: the list was sorted by its last message until a sent message kept moving the open room to the top. All rooms appear directly in one flat list (#Q4940).

## Live

- **No socket of its own** (#Q4759): chat rides core's member feed, one socket per signed-in tab at `/ws/feed` (`MemberFeedSocketController`, `MemberFeedConnection` in the shell). Its frames are of kind `chat` (`ChatFeedKind`), their bodies still `chatServerFrameSchema` / `chatClientFrameSchema`. `ChatLive.send` emits through `MemberFeed`; `ChatTyping` registers the `chat` handler on `MemberFeedHandlers`; `useChatFeed` listens through `useMemberFeed`. `ChatLiveFeed` stays the per-project subscriber, mounted for any member (`project:read`) since personal bot conversations stream with Chat off (#Q5697); it refreshes room unreads only with the capability and `chat:read`.
- **Every frame is addressed by the server** (`ChatLive.send`) to `ChatAudience.of(room)`, read at send time: the privacy rule, and why a removed member stops receiving at once.
- **A send answers before its frames go** (#Q4112): `ChatMessageService.send` stores the message and returns it, then sends `message.created` (and starts an `@lore` run) through `BackgroundTaskProvider` so fan-out latency never holds up the sender. The page shows the message as pending meanwhile. A spec reading a send's frames waits for `RecordingChatLive.created(id)`.
- **A frame is a hint.** The page's messages are one `useInfiniteQuery` entry (`["chat-messages", projectId, roomId]`) that frames are written into; the room list and unread counts are invalidated, at most once per half second. On every reconnection after the first, the page invalidates all three and reads the database again.

## Permissions

`chat:read` (Viewer), `chat:write` (Member), `chat:manage` (Admin), declared in core's `LorePermissions` and claimed by the capability's `permissionGroups`. Migration `chat_permissions` granted them to stored ranks and API keys. They gate team rooms and direct messages only.

**Bots are not Chat's** (#Q5697): the bot list, a bot's avatar, Settings > Bots, a member's personal bot conversations (the assistant float and Agents mode) and their attachments and live frames are gated on core's `project:read`, plus `ai:chat` to send or upload, whether or not the `chat` capability is on. Writing a bot is `bot:manage`, a Core group of its own (`bot`, claimed by no capability, so in every rank matrix): `chat:agent` until migration `bots` renamed the stored grants (and gave `bot:*` to a `chat:*` holder). `@bot` mentions inside a room are a room message, so Chat's.

## Bots and the agents that run them

Every chat conversation — project rooms (`@lore` and project bots) and the assistant panel's hidden personal rooms (`ChatPersonalRoomService`) — runs on the project's Agent host (#E202):

- **`BotEngine`** resolves `(host, agentAccount, model, source)` for `@lore` or a project `bots` row (session-capable Claude Code or GitHub Copilot CLI account on a Bay host supporting `Messages: true`; Antigravity is refused for chat).
- **`ChatHostSessions`** owns persistent per-`(roomId, userId, agentKey)` sessions in `chat_sessions` (`chat-<sessionId>` isolated workspaces, or preserved prompt-job workspaces for #Q4900 continuations). Live turns reuse the warm Bay `chat` lane via `job-message` over stdin (with async fallback to `--resume`), delegate incremental Claude `stream-json` / ACP NDJSON parsing to **`ChatStreamParser`**, stream live text deltas and tool steps over `ChatLive` (#Q4894), and guard private/personal chat jobs via `HostJobs.registerVisibilityGuard`.
- **`ChatHostPreamble`** builds the first-turn chat preamble (workspace, `./src` read-only checkout when `source: "read"`, Lore chat rules pointing at `https://alepha.dev/lore/llms.txt`, `<persona-and-playbook>`, `<agent-memory>`, project skills from core's `ChatSkillDirectory` port when `prompts` is on) and per-turn `<room-messages>` / `<page-context>` blocks.
- **`ChatPendingCallService`** registers on `JobKeyService.registerChatApprovalGate`: MCP calls to a tool declaring `destructiveHint: true` (the deletes nobody can take back, and nothing else: #Q5093) are held in `chat_pending_calls` before execution, pausing the answer on a confirmation card until the mentioner approves (granting a one-shot approval keyed on `(sessionId, userId, tool, argumentsHash)` and audited under `LoreAudits.assistant`).
- **`ChatSessionWakes`** (#Q5803) wakes an Agents session: Lore posts a message marked `wake` (drawn as a "Woken" row) and starts a turn as the member, through `ChatPersonalRoomService.send` (a Job session pokes or resumes). One pending wake per room (`chat_session_wakes.pendingRoomId`, unique), claimed atomically on fire so one replica posts, every right re-checked at fire time (a failing check cancels with its reason and posts nothing), a running turn or a queued job deferring it a minute. Guardrails: a timer at least 60 s away, at most 20 wakes or 24 h in a row without a member message. `session_wake_list` / `session_wake_cancel` (`lore session wake list|cancel`) read and cancel. `session_wake_in` (`lore session wake in`, #Q5805) sets a timer for the caller's own session (its job key's room, or its job's Job session) or a named one; a wake with a time fires from the `chat.wake-session` `$job`, keyed by wake **and** time (a used key dedups every later push), and the `chat.sweep-wakes` cron every minute fires one whose job was lost. Re-arming is the woken turn's call, bounded by the chain. `session_wake_on` (`lore session wake on`, #Q5804) asks an event wake on one quest (`quest.status_changed`, Plan's, read through core's `QuestStatusPort`; optional `targetStatus`) or one job (`agent.job.succeeded|failed|cancelled`): the `chat-wakes` project event listener hears those events only while such a wake is pending, and fires the wakes matching the subject (and target status). A target already reached (or passed: the quest is further along `in_progress → review → landing → completed`) answers `reached` and asks nothing; a job wake on a job whose end raises no event (not `kind: "agent"`, or Prompts off) is refused (#Q5832); an event wake still pending after 24 h is expired by the sweep. A deferred event wake keeps what happened in `firedEvent`, which its retry reads back. `quest.status_changed` comes from the single transitions and, through `QuestStatusEvents.trackMany`, from the bulk writes (member removal, epic draft/ready, attach/detach, epic shelve and unshelve, a job's hand-back).
- **`BotMemoryService` & `BotMemoryTools`** manage bot memory folios through core's `AgentMemoryFolioPort` (filled by `@lore/remember`) and expose `memory_update` solely to a project bot's chat job keys (hidden from member tokens and `@lore`).
- **`ChatPromptBridge`** registers the `room` prompt arg type and built-in `daily-brief` prompt on `PromptRegistry`, and implements core's `ChatRoomPosts` port so succeeded prompt runs post into rooms and seed `chat_sessions` with the prompt job's exact workspace.
- **`BotUiRegistry`** (web) holds the tool labeller and write cards (`AssistantWriteCard`) lent by `LoreAssistantShell`.
- **A bot's tools only narrow** (#Q4430, #Q4895): `BotService.toolNames()` derives selectable tools from the MCP registry minus `ChatToolPolicy.EXCLUDED`, and `JobKeyService` enforces exclusions and `agent.tools` on both `tools/list` and `tools/call`. Deleting a bot is a soft delete that frees the handle; past messages keep pointing at it by `agentId`.
- **`BotRunner`** starts a mentioned bot's turn and settles a held call's decision; **`BotTools`** (`bot_*`) and `lore bot` (`BotCommand`) are the MCP and CLI pair of `BotController`.

## Notifications and lifecycle

- **Mentions** notify through core's personal `mention` event (`ChatMentionNotifier`, `MentionEvents`), after a 5-second grace in which a member reading the room marks it read and is skipped: only the named member's own subscription delivers it, never a channel, a listener or `event_list`, so a private room's text stays in the room (#Q4802).
- **`ChatLifecycle`**: project deletion removes files, reactions, mentions, members, messages and rooms, re-runnable; account deletion removes the member's memberships, mentions and reactions and keeps their messages without an author. `ChatRoomMerge` moves rooms on a merge (`general (2)` on a collision).
