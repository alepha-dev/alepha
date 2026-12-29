# Alepha - Command

## Installation

Part of the `alepha` package. Import from `alepha/command`.

```bash
npm install alepha
```

## Overview

Declarative CLI command framework.

**Features:**

- CLI command definitions
- Interactive CLI prompts (plain readline)
- Command execution with captured output (streamed live at DEBUG level)
- Environment variable utilities
- Schema validation for CLI arguments

## API Reference

### Primitives

- [`$command`](/docs/reference-primitives-$command) - Declares a CLI command.
- [`$commandMiddleware`](/docs/reference-primitives-$commandmiddleware) - Applies middleware functions (such as CLI-wide error translation or context

### Providers

- [`CliProvider`](/docs/reference-providers-cliprovider) - CLI provider for parsing and executing commands.
- [`CommandProgress`](/docs/reference-providers-commandprogress) - Reports a command's steps to the file `ALEPHA_PROGRESS_FILE` names, one
- [`ConsoleInputProvider`](/docs/reference-providers-consoleinputprovider) - What a command reads from stdin, as a seam a spec can substitute.
- [`ConsoleOutputProvider`](/docs/reference-providers-consoleoutputprovider) - What a command _produces_, as opposed to what it _reports_.
- [`ExclusiveProvider`](/docs/reference-providers-exclusiveprovider) - A machine-wide FIFO queue for CLI commands that must not run concurrently.
- [`MemoryInputProvider`](/docs/reference-providers-memoryinputprovider) - Stdin from memory, for specs.
- [`MemoryOutputProvider`](/docs/reference-providers-memoryoutputprovider) - Captures command output instead of writing it to stdout.

### Environment Variables

Environment variables used to configure this module. These can be set in your `.env` file or through your deployment configuration.

| Variable          | Type | Default | Description                         |
| ----------------- | ---- | ------- | ----------------------------------- |
| `CLI_DESCRIPTION` | text |         | Description of the CLI application. |
| `CLI_NAME`        | text | cli     | Name of the CLI application.        |
