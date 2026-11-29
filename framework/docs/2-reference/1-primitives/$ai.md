# $ai

## Import

```typescript
import { $ai } from "alepha/ai";
```

## Overview

Declares an assistant: a system prompt, the `$action`s it may call, and a
tool loop that runs them as the signed-in user.

- **Tools are `$action`s.** Each becomes a tool named after the action,
  described by its `description`, taking `{ params, query, body }` for the
  parts the action declares. It runs through `action.run(input, { user })`,
  so the action's own `use: [$secure(...)]` decides, and the assistant can
  never do more than the user could. A refusal, a validation error or a
  thrown error goes back to the model as a tool error.
- **A `$tool` is a tool too** (`alepha/mcp`), so a tool written for outside
  agents is offered to the assistant without a wrapper action. The model
  sees its `description` and `schema.params`; the call runs
  `tool.execute()` as the turn's user (its `use: [$secure(...)]` decides)
  with the turn's signal as `context.signal`. It is not an MCP call:
  `mcp:tool:call:end` does not fire.
- **Mutations wait for the user.** A call to a non-GET action, or to a
  `$tool` that is not `annotations.readOnlyHint` (or whatever `confirm`
  says), pauses the turn with a `confirm` event; a client tool (see
  `clientTool`) pauses with a `client_tool` event.
- **Re-entrant.** The loop's whole state is the message list. A pause ends
  the stream; resuming is a new `stream()` with the stored messages and
  `resume: { callId, decision }` or `{ callId, result }`. An approved call
  runs the input stored in the messages, never input sent back by a
  browser. Nothing lives in memory between requests, which is the shape
  that works on Workers.
- **Page context** rides on the latest user message, capped at 8 KB, never
  in the system prompt, which stays cacheable.

## Options

| Option            | Type                                                       | Required | Description                                                                          |
| ----------------- | ---------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------ |
| `name`            | `string`                                                   | No       | Name of the assistant, in logs                                                       |
| `model`           | `string`                                                   | No       | Model id for this assistant                                                          |
| `system`          | `string \| ((ctx: { user?: UserAccountToken }) => string)` | Yes      | The system prompt, or a function of the user                                         |
| `tools`           | `AiToolList \| (() => AiToolList)`                         | No       | The tools: `$action`s, `$tool`s (`alepha/mcp`), and client tools from `clientTool`   |
| `allow`           | `Object`                                                   | No       | The tools this user is offered on a turn, by name: what the model sees               |
| `confirm`         | `Object`                                                   | No       | Whether a call to this tool waits for the user's approval                            |
| `summarize`       | `Object`                                                   | No       | What a call that succeeded wrote, as a short line                                    |
| `maxSteps`        | `number`                                                   | No       | Model calls per turn                                                                 |
| `turnTokens`      | `number`                                                   | No       | Tokens (input plus output, summed over the model calls) one turn may spend           |
| `maxCallsPerTool` | `number`                                                   | No       | Calls of one tool a turn may make                                                    |
| `maxResultLength` | `number`                                                   | No       | Characters of one tool result the model reads; the rest is cut with `...[truncated]` |
| `timeout`         | `DurationLike`                                             | No       | Wall-clock bound on one `stream()`, aborting the model call in flight.               |
| `maxTokens`       | `number`                                                   | No       | Upper bound on the tokens of each model response.                                    |

## Examples

```ts
class Support {
  invoices = $inject(InvoiceApi);

  assistant = $ai({
    system: "You help with invoices. Be brief.",
    tools: [this.invoices.list, this.invoices.create],
  });

  async answer(messages: AiMessage[], user: UserAccountToken) {
    for await (const event of this.assistant.stream({ messages, user })) {
      // persist `message` events, forward `text`, stop on a pause
    }
  }
}
```
