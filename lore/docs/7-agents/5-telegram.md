# Telegram gateway

Talk to a project's chat agents away from Lore using a Telegram bot. Each
project can connect one Telegram bot, and each project member links their own
Telegram account with a short-lived one-time code.

## Setup (project admins)

1. Create a bot with `@BotFather` on Telegram and copy its token.
2. In Lore, make sure the **Chat** capability is enabled and the project has a
   default Agent host with a session-capable account (Claude Code or GitHub
   Copilot).
3. Open **Settings > Members > Agents** and scroll to **Telegram bot** (needs
   the `chat:manage` permission).
4. Paste the bot token, optionally pick a **Default agent** (`@lore` by
   default), and click **Save bot**.

Lore seals the bot token at rest (it is never returned after save), generates a
random webhook secret, and registers Telegram's webhook at
`POST /api/webhooks/telegram/:projectId`. Every incoming webhook request is
verified against `X-Telegram-Bot-Api-Secret-Token` in constant time before any
update is parsed.

## Linking your account

1. Open your **Account** dialog in Lore and select **Telegram**.
2. Find the project and click **Generate link code**.
3. Send `/start <code>` to the project's Telegram bot within 15 minutes.

Linking checks that you belong to the project and hold permission to talk to
project agents. Unlinked senders, or members who leave the project or lose chat
access, are refused with instructions on how to link.

## Talking to agents

- Send any message to the bot to run a turn in your private personal room with
  the project's default agent. Your session, repository access and permissions
  match the in-app assistant panel.
- Send `/agent <handle>` to switch to another chat agent of the project, or
  `/agent` to switch back to `@lore`.
- When an agent proposes a write that requires confirmation (destructive
  actions, release publishes, deploys, prompt creation or prompt runs), Lore
  sends an interactive message with **Approve** and **Deny** buttons. Only the
  member who started the turn can decide.
- When the turn finishes, Lore posts the final reply back to Telegram (split
  into chunks of at most 4096 characters when longer).

## Forwarding scheduled prompt replies

Scheduled prompts that post to your `personal` room (such as **Daily brief**)
automatically forward to your linked Telegram chat when **Forward prompt
replies** is enabled in **Account > Telegram**.
