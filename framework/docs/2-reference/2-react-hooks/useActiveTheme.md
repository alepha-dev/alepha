# useActiveTheme

## Import

```typescript
import { useActiveTheme } from "alepha/react/ui";
```

## Overview

The selected theme itself, where `useTheme` gives its id: what a
component reads to follow a setting of the theme, such as `tabs`.

An id the list does not hold is this browser's copy of a custom theme
(`UiThemeStorage`), or else the first theme. The server and the hydration
pass see the default theme, as `useTheme` does.

## Examples

const look = useActiveTheme()?.tabs ?? "folder";
