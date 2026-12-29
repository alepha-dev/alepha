# Compile Command

Compile a built `dist/` into one executable, with the client's `public/` files inside it.

## Quick Start

```bash
alepha build --runtime bun
alepha compile --output my-app
# → dist/my-app
```

The binary carries its own runtime: nothing has to be installed where it runs. It serves its assets from inside itself, ETag and precompressed brotli included.

## It compiles the bun slice, and only that one

`bun build --compile` is what exists, so the binary is a Bun binary and the bundle it embeds has to be the one resolved against Bun's export conditions. A `dist/` with no `index.bun.js` is refused by name:

```txt
`alepha compile` needs the bun slice, and `index.bun.js` is not in the build.
Rebuild with `alepha build --runtime bun` (or add `bun` to `build.runtime`).
```

⚠️ It never falls back to whichever slice is there. The **node slice runs under Bun**, which makes that fallback plausible and wrong: it would compile the generic build and quietly discard the reason the bun slice exists, producing a working binary with every Bun-native API and every dependency the bun conditions exist to drop still inside it. A binary that works is the worst available failure, because nothing ever says the slice was wrong.

When Node gains the same capability, the command switches which slice it picks and nothing else moves.

## It consumes `dist/`

`server/` and `public/` are removed once the binary carries them, and so is **every** slice's entry wrapper, read from the manifest. `manifest.json` stays, and the project's `migrations/` is copied in beside the binary:

```txt
dist/
  my-app          the binary
  manifest.json
  migrations/     when the app has any
```

Leaving a sibling `index.node.js` behind would leave a file importing a `server/` that no longer exists: it looks runnable, is not, and fails with a resolution error naming nothing about the compile that removed its chunks.

## Ahead of time

⚠️ **Experimental.** It relies on a Bun feature that is itself experimental.

```bash
alepha compile --aot --output my-app
```

Bun compiles the app to machine code when it builds the binary, instead of when the binary runs. The app starts faster, uses less memory and, for a server, often answers its first requests sooner. A server that runs for days gains less: Bun's ordinary engine optimizes the code it runs often, and catches up. Measure your own app before you choose.

- **Bun 1.5 or later**, checked before anything is compiled. An older Bun accepts the flag and ignores it, so the command refuses it and names the version it found.
- **This machine only.** Bun cannot compile ahead of time for another system, architecture or libc, so a `--target` naming one is refused. For a Linux image, use [`alepha image --compile --aot`](/docs/cli-commands-image#ahead-of-time), which compiles inside Docker.
- **Only the code in the build is in the binary.** An `import()` or a `require()` whose path is computed at run time throws when it names a file that is not in it.
- **Code made from a string still works, but is not compiled**: `eval` and `new Function` run in an interpreter.
- **Not with `--desktop`.**

Class names are kept, so logs and errors name your services as usual.

### Stack traces

A stack trace of such a binary names the bundle, not your source: Bun applies no source map there. The build's server source maps are kept beside the binary, in `dist/sourcemaps/`. They hold your source code, so keep them as an artifact of the build and do not ship them. [`alepha stacktrace`](/docs/cli-commands-stacktrace) reads a trace back with them:

```bash
alepha stacktrace --file error.log
```

## The health probe inside it

Every binary answers one argument by itself:

```bash
./my-app --alepha-healthcheck; echo $?
```

It asks `/health` on `127.0.0.1`, on the port in `SERVER_PORT` (3000 by default), and exits with 0 when the app is ready and 1 otherwise. The app itself is not loaded. The image of [`alepha image --compile`](/docs/cli-commands-image#health) uses it as its `HEALTHCHECK`. Any other arguments reach the app as they are.

## `./dist` only

It never unpacks an archive. If you have one, unpack it first.

## Options

| Flag             | Description                                                                                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--output`, `-o` | File name of the binary inside `dist/` (default: `app`). Lowercase letters, digits, `.`, `_` and `-`, starting with a letter or a digit                                                                |
| `--target`       | Bun target triple, e.g. `bun-linux-arm64-musl` (default: this machine)                                                                                                                                 |
| `--minify`       | Minify the compiled output (default: on); `--no-minify` turns it off                                                                                                                                   |
| `--aot`          | Experimental: compile to machine code [ahead of time](#ahead-of-time). Needs Bun 1.5, and builds for this machine only                                                                                 |
| `--desktop`      | Build a native macOS app, `dist/<name>.app`, from the top-level `desktop` config. Needs `@alepha/desktop`; macOS only, for this Mac's architecture. See [Desktop App](/docs/guides-deployment-desktop) |

⚠️ There is no `compile:` config key. Four settings, all flags (`--desktop` reads the top-level `desktop` key, and nothing else does): a key nobody sets is worse than four flags, and `alepha image` drives the triple itself rather than reading one from config.

⚠️ **The triple picks the libc.** A Bun `--compile` binary is not static: it needs an interpreter, `libstdc++` and `libgcc`. Building for a container means naming the triple its base provides, which is what [`alepha image`](/docs/cli-commands-image) does for you.

## Running it

```bash
cd dist && APP_SECRET=... SERVER_HOST=127.0.0.1 ./my-app
```

- Run it from the directory holding `migrations/`: the app reads them relative to where it starts.
- Set `SERVER_HOST`: under Bun, `localhost` listens on IPv6 `::1` only.
- Expect about 60 MB, almost all of it the Bun runtime. On Windows, or with a `bun-windows-*` target, the file is `my-app.exe`, and Alepha's nightly run compiles an app there.
