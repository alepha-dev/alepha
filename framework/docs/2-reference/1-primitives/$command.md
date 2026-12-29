# $command

## Import

```typescript
import { $command } from "alepha/command";
```

## Overview

Declares a CLI command.

This primitive allows you to define a command, its flags, and its handler
within your Alepha application structure.

A flag is passed as `--name value` or `--name=value`. A boolean flag needs
no value: `--compile` turns it on, and either `--no-compile` or
`--compile=false` turns it off. A `--` token ends flag parsing, so every
token after it is an argument even when it starts with a dash.

## Options

| Option        | Type                           | Required | Description                                                                                                                                                       |
| ------------- | ------------------------------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `use`         | `TUse`                         | No       | Middlewares wrapping this command's handler                                                                                                                       |
| `handler`     | `Object`                       | Yes      | The handler function to execute when the command is matched                                                                                                       |
| `name`        | `string`                       | No       | The name of the command                                                                                                                                           |
| `description` | `string`                       | No       | A short description of the command, shown in the help message.                                                                                                    |
| `aliases`     | `string[]`                     | No       | An array of alternative names for the command.                                                                                                                    |
| `flags`       | `T`                            | No       | A Zod object schema defining the flags for the command                                                                                                            |
| `env`         | `E`                            | No       | A Zod object schema defining required environment variables                                                                                                       |
| `args`        | `A`                            | No       | An optional Zod schema defining the arguments for the command                                                                                                     |
| `root`        | `boolean`                      | No       | Marks this command as the root command                                                                                                                            |
| `pre`         | `string`                       | No       | Run this command's handler BEFORE the specified target command                                                                                                    |
| `post`        | `string`                       | No       | Run this command's handler AFTER the specified target command                                                                                                     |
| `hide`        | `boolean`                      | No       | If true, this command will be hidden from the help output.                                                                                                        |
| `progress`    | `boolean`                      | No       | Report each `run` step of this command, with its state, its duration and its last output lines, to the file the `ALEPHA_PROGRESS_FILE` environment variable names |
| `mode`        | `boolean \| string`            | No       | Adds a `--mode, -m` flag to load environment files                                                                                                                |
| `children`    | `CommandPrimitive<any, any>[]` | No       | Child commands (subcommands) for this command                                                                                                                     |
