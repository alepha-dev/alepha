# useStreamReveal

## Import

```typescript
import { useStreamReveal } from "@alepha/ui/ai";
```

## Overview

The text of a streamed answer as it should be drawn now: it flows word by
word at the pace it is written, instead of jumping by the blocks the
stream delivers (`StreamReveal`).

Only text seen streaming animates: text that was there on the first render
(the history, a page opened in the middle of an answer), an edit, and
everything under `prefers-reduced-motion` show at once.
