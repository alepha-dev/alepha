# useStreamReveal

## Import

```typescript
import { useStreamReveal } from "@alepha/ui/ai";
```

## Overview

The reveal of a streamed answer, drawn with `AiChatStreamedText`: it flows
word by word at the pace it is written, instead of jumping by the blocks
the stream delivers, and each word fades in.

Only text that arrives after the first render animates: text that was
there on it (the history, a page opened in the middle of an answer), an
edit, and everything under `prefers-reduced-motion` show at once.
