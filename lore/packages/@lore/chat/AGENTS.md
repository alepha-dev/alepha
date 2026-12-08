# AGENTS.md: @lore/chat

**Chat** (#E161, design folio #F1528): project rooms, where members talk to each other and to the Lore agent. The fifth capability, `chat`, chosen in the project creation wizard and switched in Settings. It imports `@lore/core` only (`check:conventions`, `scripts/lore-package-graph.ts`). Read the repository's `AGENTS.md` first, then `packages/@lore/core/AGENTS.md`.

## Layout

`src/api` (module `LoreChatApi`), `src/mcp` (`LoreChatMcp`), `src/web` (`LoreChatWeb`, which injects `ChatRouter` and `ChatShell` from `register()`), `src/schemas`. Strings live in core's locales, like every package's.

## Routes

| Path                       | Route name        | Page (lazy)               |
| -------------------------- | ----------------- | ------------------------- |
| `/:projectSlug/chat`       | `projectChat`     | `components/ChatPage.tsx` |
| `/:projectSlug/chat/:room` | `projectChatRoom` | `components/ChatPage.tsx` |

Both 404 when the project has chat off or the rank lacks `chat:read`. A room is named in the URL by its name, unique in its project; with none, a wide screen opens `general` and a phone shows the room list.

## The room list

One order for the whole project (`chat_rooms.position`): a rank with `chat:manage` drags a room, or moves it from the keyboard, as the project dock is reordered (`ProjectRail`), and `reorderChatRooms` stores every listed room's index. Rooms never placed follow, oldest first. Nothing said in a room moves it: the list was sorted by its last message until a sent message kept moving the open room to the top. Rooms quiet for a week, and archived ones, fold behind one row.

## Live

- **No socket of its own** (#Q4759): chat rides core's member feed, one socket per signed-in tab at `/ws/feed` (`MemberFeedSocketController`, `MemberFeedConnection` in the shell). Its frames are of kind `chat` (`ChatFeedKind`), their bodies still `chatServerFrameSchema` / `chatClientFrameSchema`. `ChatLive.send` emits through `MemberFeed`; `ChatTyping` registers the `chat` handler on `MemberFeedHandlers`; `useChatFeed` listens through `useMemberFeed`. `ChatLiveFeed` stays the per-project subscriber, still gated on the capability and `chat:read`.
- **Every frame is addressed by the server** (`ChatLive.send`) to `ChatAudience.of(room)`, read at send time: the privacy rule, and why a removed member stops receiving at once on Node and on Workers.
- **A send answers before its frames go** (#Q4112): on Workers each recipient is a Durable Object call, seconds for a project, so `ChatMessageService.send` stores the message and returns it, then sends `message.created` (and starts an `@lore` run) through `BackgroundTaskProvider`. The page shows the message as pending meanwhile. A spec reading a send's frames waits for `RecordingChatLive.created(id)`.
- **A frame is a hint.** The page's messages are one `useInfiniteQuery` entry (`["chat-messages", projectId, roomId]`) that frames are written into; the room list and unread counts are invalidated, at most once per half second. On every reconnection after the first, the page invalidates all three and reads the database again.

## Permissions

`chat:read` (Viewer), `chat:write` (Member), `chat:manage` (Admin), declared in core's `LorePermissions` and claimed by the capability's `permissionGroups`. Migration `chat_permissions` granted them to stored ranks and API keys.

## The agent

`@lore` (#Q3930) is declared here and answered by the app (the personal room of #Q3942 was removed by #Q3972: asking Lore alone is the app's dock, not a room):

- **`ChatResponderRegistry`** (server): a responder has a `name` (the mention handle), a `label`, `respond` and `resume`. A message naming a registered agent starts `ChatAgentRunner.start`.
- **`ChatAgentRunner`** runs in the background of the request that sent the mention (`BackgroundTaskProvider`), with its own 5-minute signal, inside `McpProjectScope.pinned(room.projectId)`. It writes the answer into an agent message (`agentRun`: status, mentioner, tool trace, the paused write), stored as it grows so a reload mid-answer shows the text so far. On Workers it has the `waitUntil` window (about 30 s); a run cut short is stored as failed.
- **`ChatAgentUiRegistry`** (web): the tool labeller and the write cards an answer is drawn with; the app lends the assistant's own.
- **One run per room and member**, failures stored as an answer, an agent's message never starts a run (it never goes through `send`).
- **A project's own agents** (#E170): `chat_agents` rows (handle, name, avatar, pre-prompt, model, tools), written with `chat:agent`. The registry answers them with its **engine**, the responder registered with `engine: true` (the app's `lore`), so with AI off none answers. A run passes the agent as `ChatAgentRequest.agent`; the app sends its pre-prompt as `$ai` instructions after Lore's own prompt, never instead of it, its model as the turn's model, and its tools as the turn's tools, all server-side only and kept on a resume.
- **An agent's memory** (#Q4612): a text folio named after it in the project's `agents` directory, `chat_agents.memoryFolioId`, no foreign key (folios are Remember's). Chat does not import Remember, so `ChatAgentMemory` is the seam the app fills (`apps/lore/src/assistant/LoreAgentMemory.ts`): `create` when an agent is saved (best effort, as its creator), `shortIds` for the link on the agents page. A run of a project agent carries its id in the context (`ChatAgentRunner.agentOfRun`), which is how the app's `memory_update` writes that agent's folio and no other; the app reads the folio into the instructions after the playbook, offers `memory_update` beside the agent's tools when the mentioner is offered `folio_update`, never asks for a card, and refuses past 8,000 characters.
- **An agent's tools only narrow** (#Q4430): the names it declares, none meaning every tool. The app offers a run what the mentioner may be offered (`LoreAiToolAccess`) narrowed to that list, never the list as saved, since a turn's tools win over `$ai`'s `allow`. The names are the app's, so it sets `ChatResponderRegistry.toolNames`, with AI on or off, and `ChatAgentService` refuses an unknown one on the `tools` field when the agent is saved. A member's run log is kept per room and agent (`chat_room_members.aiConversations`, keyed `lore` or the agent's id). Deleting an agent is a soft delete that frees the handle; messages and mentions point at it by `agentId`.

## Notifications and lifecycle

- **Mentions** notify through core's personal `mention` event (`ChatMentionNotifier`, `MentionEvents`), after a 5-second grace in which a member reading the room marks it read and is skipped: only the named member's own subscription delivers it, never a channel, a listener or `event_list`, so a private room's text stays in the room (#Q4802).
- **`ChatLifecycle`**: project deletion removes files, reactions, mentions, members, messages and rooms, re-runnable; account deletion removes the member's memberships, mentions and reactions and keeps their messages without an author. `ChatRoomMerge` moves rooms on a merge (`general (2)` on a collision).
