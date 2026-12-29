# Docker Deployment

Build a runtime artifact, then turn it into a container image:

```bash
alepha build --runtime node
alepha image --tag
```

`manifest.json` requires `manifestVersion: 2`. Rebuild an older artifact before deploying it. Lore, Bay and other artifact consumers must accept this major; additive fields do not change it.

`alepha image` reads `manifest.json` from `build.output.dist` (default `dist/`) and packages the first declared runtime slice. Building needs an image name: `image.tag` in the config (see below), unless `--tag` is a complete `name:tag`. A workerd primary slice is refused because it cannot start a container process; a static one gets an image of its own (see [A static site](#a-static-site)). The docker CLI is required; this command belongs to a local machine or CI runner.

## Dockerfile ownership

With no Dockerfile in the app directory, Alepha generates one beside `alepha.config.ts`. Commit and edit that file. An existing Dockerfile is reused unchanged, with a warning if the manifest facts recorded in its header have moved. The build context is `dist/`, not the app directory.

```bash
alepha image --dockerfile         # generate without building an image
alepha image --tag=1.3.4          # configured name, version 1.3.4
alepha image --tag=myorg/app:v2   # complete tag override
```

| `--tag` value        | Image                    |
| -------------------- | ------------------------ |
| `--tag`, no value    | `<image.tag>:latest`     |
| `--tag=1.3.4`        | `<image.tag>:1.3.4`      |
| `--tag=:1.3.4`       | `<image.tag>:1.3.4`      |
| `--tag=myorg/app:v2` | `myorg/app:v2`, verbatim |

Every form but the last needs `image.tag` in the config.

The artifact has an `index.<runtime>.js` wrapper, `server/<runtime>/` chunks, `public/` assets, its manifest and package metadata, and with `build.sbom` a CycloneDX SBOM of what the bundles contain (`sbom.cdx.json`, see [Software Bill of Materials](/docs/cli-commands-build#software-bill-of-materials)). Migrations are copied into the image context when present. There is no generated Dockerfile inside `dist/`.

## Configuration

Image settings are top-level `image`, separate from `build`:

```typescript check filename=alepha.config.ts
import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  build: { runtime: ["node"] },
  image: {
    env: {
      DATA_DIR: "/data",
      DATABASE_URL: "sqlite:///data/app.db",
    },
    volumes: ["/data"],
    tag: "ghcr.io/myorg/myapp",
    oci: true,
    labels: {
      source: "https://github.com/myorg/myapp",
      licenses: "MIT",
    },
  },
});
```

| Setting            | Meaning                                                  |
| ------------------ | -------------------------------------------------------- |
| `image.from`       | Base image (default `node:26-alpine`, `oven/bun:alpine`) |
| `image.command`    | Server command (default `node` or `bun`)                 |
| `image.run`        | Shell commands (`RUN`) executed as root after `WORKDIR`  |
| `image.install`    | Extra packages for the generated standard image          |
| `image.env`        | Baked defaults, overridden by runtime environment values |
| `image.volumes`    | Volume mount points                                      |
| `image.user`       | Container user (default 1000, 65532:65532 compiled)      |
| `image.tag`        | Default image name                                       |
| `image.platforms`  | Platforms to build for, e.g. `["linux/amd64"]`           |
| `image.args`       | Docker build arguments as a string array                 |
| `image.sbom`       | Attach an SBOM attestation (needs `build.sbom`)          |
| `image.provenance` | Attach a `mode=max` provenance attestation               |
| `image.oci`        | Write the OCI labels below                               |
| `image.labels`     | `source`, `title`, `description`, `licenses`             |

With `oci: true`, each `image.labels` field becomes an `org.opencontainers.image.*` `LABEL` line in the generated Dockerfile (`source` is what links a GHCR package to its repository), and `alepha image` adds `revision` (the git commit), `created` and `version` (from the tag) at build time. Without `oci`, `image.labels` is ignored. The generated Dockerfile always labels the image `dev.alepha.runtime`, naming the slice it runs.

The generated standard image uses a Node or Bun base and installs runtime dependencies only when the artifact declares them. Each declared volume is prepared before its `VOLUME` line. Named volumes inherit those permissions; bind mounts retain the host directory's permissions. Baked values are public image defaults, so deliver secrets at runtime.

## Another architecture

Laptops are often arm64 and clusters amd64. Name the platform, so the image (and a compiled binary inside it) is built for where it runs:

```bash
alepha image --platform linux/amd64 --tag
alepha image --platform linux/amd64,linux/arm64 --push --tag=1.4.0   # a multi-arch index
```

A multi-platform image is pushed as it is built (`--push`), unless the local daemon uses the containerd image store. Building for a platform other than the host's runs the Dockerfile's `RUN` lines under emulation, which needs binfmt handlers on Linux: `docker run --privileged --rm tonistiigi/binfmt --install all`. See [Platforms](/docs/cli-commands-image#platforms).

## SBOM and provenance

For software delivered as an image, buyers and the EU Cyber Resilience Act ask for a machine-readable SBOM. Turn on the build's own list, then attach attestations as the image is pushed:

```typescript check filename=alepha.config.ts
import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  build: { sbom: true },
  image: { tag: "ghcr.io/myorg/myapp", sbom: true, provenance: true },
});
```

```bash
alepha build
alepha image --push --tag=1.4.0
```

The image carries `/app/sbom.cdx.json` (CycloneDX, what the bundles contain), and its index carries an SPDX SBOM attestation, which lists those packages too, and a SLSA provenance. Read them back with `docker buildx imagetools inspect ghcr.io/myorg/myapp:1.4.0 --format '{{json .SBOM}}'` (or `.Provenance`). Without `--push`, attestations need the containerd image store; `alepha image` says so before it builds.

⚠️ Provenance is recorded in `mode=max`, which includes the build arguments: never pass a secret as `--build-arg` in `image.args`. Signing the image (cosign) is a step of your CI, after the push. See [Evidence: SBOM and provenance](/docs/cli-commands-image#evidence-sbom-and-provenance).

## Compiled image

```bash
alepha build --runtime bun
alepha image --compile --tag
```

This compiles the Bun slice first, then packages the binary on `gcr.io/distroless/cc-debian12` by default. `--compile my-app` names the binary. The base determines the Linux Bun target triple: a Bun binary needs libc and supporting libraries, so `scratch` and `distroless/static` are refused. A compiled image runs as `65532:65532` by default, owns `/app` and every `image.volumes` path, and needs no shell to do it; `image.user: "root"` opts back. It boots with a read-only root file system when `DATA_DIR` points at a declared volume (see [Non-root by default](/docs/cli-commands-image#non-root-by-default)). A compiled Dockerfile generated before this ran as root: regenerate it, and check the app writes nowhere else. Runtime dependencies must be bundled and `image.install` is ignored. `image.run` needs a base with a shell, which the default one has not: set `image.from`, to `alpine:3.24` for example.

`alepha image --compile --aot` compiles the binary to machine code inside Docker, for a faster start and less memory. It is experimental: see [Ahead of time](/docs/cli-commands-image#ahead-of-time).

For a binary without an image, use [alepha compile](/docs/cli-commands-compile). For the complete image contract, see [alepha image](/docs/cli-commands-image).

## A static site

A `runtime: ["static"]` artifact holds no server code, and its image still
needs a process. `alepha image` bundles one into `dist/static-server.mjs`:
Alepha's own static server (`StaticSiteServer` from `alepha/server/static`),
with nothing of the app in it. The generated Dockerfile runs it like a node
slice: `node:26-alpine` (or `bun` on a Bun base), as uid `1000`, on
`SERVER_PORT` (`3000`), with the same healthcheck on `/health`. `image.from`,
`image.user`, `image.env` and the labels apply as they do to any image;
`--compile` is refused, since a static artifact has no bun slice.

The server answers as Cloudflare and Bay do for the same files:

- `/about` from `about.html` (the prerender writes pages flat), then
  `about/index.html`;
- any other path without an extension from `200.html` with status 200, the SPA
  shell;
- anything else, a missing `.js` included, from `404.html` with status 404;
- the `_headers` rules on every response, and the `.br` copy when the client
  accepts it.

When the build lists `browser` keys in `manifest.json`, `/config.js` is
answered from the container's environment for those keys, and only those: one
image, many environments, with no entrypoint rewriting a file
(see [One Build, Many Environments](/docs/guides-deployment-static#one-build-many-environments)).

```bash
alepha build --runtime static
alepha image --tag=myorg/site:1.0.0
docker run -p 8080:3000 -e API_URL=https://api.example.com myorg/site:1.0.0
```

The same rules are a `$serve` option, `site: true`, off by default.

## Running

```bash
docker run -p 3000:3000 --env-file .env.production ghcr.io/myorg/myapp:latest
```

The generated image sets `SERVER_HOST=0.0.0.0`; supply `SERVER_PORT` to change the listening port.

The standard image declares a `HEALTHCHECK` on `/health`, probed with the runtime's own `fetch` on `SERVER_PORT`, so `docker ps` shows `healthy` once the app is ready, compose can wait for it with `depends_on: condition: service_healthy`, and Bay reads it as readiness. The compiled image has the same one, and the binary probes itself. A Dockerfile generated before this was added has no `HEALTHCHECK` either: delete it and run `alepha image --dockerfile` to regenerate it. See [Health](/docs/cli-commands-image#health). Both standard and compiled apps serve their client assets and apply the artifact's `_headers` file. See [Static File Headers](/docs/guides-deployment-headers).

To run the image on Kubernetes (probes, shutdown, a read-only root file system), see [Kubernetes](/docs/guides-deployment-kubernetes).

Container images are an artifact format. [alepha deploy](/docs/cli-plugins-infra) drives configured infrastructure adapters; it does not turn a Docker image into an implicit provider deployment.
