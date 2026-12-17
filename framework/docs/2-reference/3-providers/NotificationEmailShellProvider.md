# NotificationEmailShellProvider

## Import

```typescript
import { NotificationEmailShellProvider } from "alepha/api/notifications";
```

## Overview

The seam through which an app wraps every fragment-based notification email
body in its own branded HTML layout.

Built-in templates (sign-in codes, password resets, API key expiry alerts)
and simple app templates emit an HTML fragment rather than a full document.
Substituting this provider lets an application wrap all of them in a single
layout - with its logo, typography, dark-mode styles, RTL direction, and
unsubscribe footer - without duplicating or forking those templates.

Templates that already emit a full HTML document (starting with `<!DOCTYPE`
or `<html`, such as templates rendered with `alepha/react/email`) bypass
`wrap` automatically so they are never double-wrapped. Plain-text
fallback derivation also runs on the inner fragment before `wrap` is
called, keeping shell chrome and hidden preview filler out of the text part.

The default implementation returns `input.html` unchanged, so an app that
does not configure a shell sees no change in behavior.
