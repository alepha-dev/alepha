# Alepha - React Ui

## Installation

Part of the `alepha` package. Import from `alepha/react/ui`.

```bash
npm install alepha
```

## Overview

Persisted UI state: color mode, theme palette, vision mode (colour-blind
palette), sidebar collapsed state.

Backed by an `alepha-ui` cookie so preferences survive reloads. The server
renders the same markup for every visitor, and an inline boot script paints
the preferences from the cookie before first paint (no flash of wrong
theme).

## API Reference

### React Hooks

- [`useActiveTheme`](/docs/reference-react-hooks-useactivetheme) - The selected theme itself, where `useTheme` gives its id: what a
- [`useColorMode`](/docs/reference-react-hooks-usecolormode) - Read and update the user's color-mode preference. `"system"` resolves to
- [`useSidebarState`](/docs/reference-react-hooks-usesidebarstate) - Read and update the sidebar collapsed state. The value is persisted via the
- [`useTheme`](/docs/reference-react-hooks-usetheme) - Read and update the active theme palette name. UI consumers typically map
- [`useUiState`](/docs/reference-react-hooks-useuistate) - The visitor's UI preferences, read so that no server render ever depends
- [`useVisionMode`](/docs/reference-react-hooks-usevisionmode) - Read and update the vision mode: `"cvd"` (colour vision deficiency) turns
