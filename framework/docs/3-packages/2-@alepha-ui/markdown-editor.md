# @alepha/ui - Markdown Editor

## Installation

```bash
npm install @alepha/ui
```

## Overview

CodeMirror 6 raw-markdown editor with view, edit, and side-by-side preview
modes, formatting toolbars, and pure document transforms.

Opt-in subpath: requires the `@codemirror/*` and `@lezer/highlight` optional
peer dependencies. CodeMirror is loaded lazily behind a `.client` boundary
so SSR server bundles carry none of it.
