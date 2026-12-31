# @alepha/ui - View

## Installation

```bash
npm install @alepha/ui
```

## Overview

The primitives an MCP Apps view can use: the ones that reach neither the
router, the server nor the container, so a view that renders a `Button`
ships a button and no application.

Same components as the package root, under the same names. `Button` has no
`href` here: a view opens a link through its host, with `openLink` of
`useMcpApp()`. Import `@alepha/ui/view.css` with them, never
`@alepha/ui/styles.css`, which carries the fonts and every component's
classes.
