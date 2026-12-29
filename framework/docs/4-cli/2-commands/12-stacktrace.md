# Stacktrace Command

Read a server stack trace back to your source files and lines.

## Quick Start

```bash
alepha stacktrace --file error.log
pbpaste | alepha stacktrace
```

```txt
at connect (./server/bun/Diyklukw.js:10:7402)
at connect (src/api/Database.ts:42:11)
```

The first line is what a binary compiled with [`alepha compile --aot`](/docs/cli-commands-compile#ahead-of-time) logs, and the second is what the command prints for it. Bun applies no source map in such a binary. An app run as JavaScript already names your source files, and needs none of this.

## The source maps

An `--aot` compile keeps them in `dist/sourcemaps/`, and neither the binary nor the image contains them. They hold your source code, so store them with the other artifacts of the build, privately.

⚠️ **They must come from the very build that logged the trace.** Chunk names carry a hash of their content, so a file another build changed is not found, and the command says which chunks it has no map for.

```bash
alepha stacktrace --file error.log --maps ./sourcemaps-1.4.0
```

## What it reads

Any text: a stack trace, or a whole log, JSON lines included. Only the positions change, and everything else is printed as it was, to standard output.

## Options

| Flag           | Description                                                               |
| -------------- | ------------------------------------------------------------------------- |
| `--file`, `-f` | File holding the stack trace or the log (default: standard input)         |
| `--maps`, `-m` | Directory of the source maps that build kept (default: `dist/sourcemaps`) |
