# @alepha/ui - Ai

## Installation

```bash
npm install @alepha/ui
```

## Overview

The in-app assistant on the client: a chat in a drawer, docked beside
the page or floating over its corner, with streamed replies, history and a confirmation card per
mutation, the headless `useAiChat`, and `useAiContext` for a page to
declare what it shows. Talks to `alepha/api/ai`.

## API Reference

### React Hooks

- [`useAiChat`](/docs/reference-react-hooks-useaichat) - The state and actions of an assistant conversation, without any UI: what
- [`useAiChatFloatDrag`](/docs/reference-react-hooks-useaichatfloatdrag) - Moves the floating assistant by its header, the way a chat
- [`useAiContext`](/docs/reference-react-hooks-useaicontext) - Declare what the current page shows the assistant: a short `page` name,
- [`useStreamReveal`](/docs/reference-react-hooks-usestreamreveal) - The reveal of a streamed answer, drawn with `AiChatStreamedText`: it flows
