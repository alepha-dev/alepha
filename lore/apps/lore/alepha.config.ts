import { defineConfig } from "alepha/cli/config";
import { i18n } from "alepha/cli/i18n";
import { bay, infra } from "alepha/cli/infra";

export default defineConfig({
  // ⚠️ Top-level `image:`, not `build.docker`. Config follows the command that
  // reads it, and Docker left `alepha build --target=docker` for `alepha
  // image`.
  image: {
    // The framework's own default since #Q3882. Spelled out all the same:
    // `.nvmrc` is v26 and the release workflow runs 26.x, and a default that
    // moved on would ship the container on a Node major nothing in CI
    // exercises, with `node:sqlite` still moving between majors.
    from: "node:26-alpine",
    tag: "ghcr.io/alepha-dev/lore",
    oci: true,
    // The evidence a buyer's security review asks for (#E134): an SBOM
    // attestation, read from `build.sbom`'s `dist/sbom.cdx.json` which the
    // image also carries, and a `mode=max` provenance. Both live in the image
    // index, so the image is built with `--push` (`image:release`): Verify
    // Lore and Release push it to a registry on the runner first.
    //
    // ⚠️ `mode=max` records build arguments: nothing secret goes in `args`.
    //
    // Both architectures, one index (#Q3858). arm64 was dropped in folio
    // #F1338 because a hand-written buildx step in `release.yml` was the only
    // multi-arch build; it came back as this option, the build `alepha image`
    // runs everywhere. The cheapest VPS plans are ARM, and so is a Mac.
    //
    // ⚠️ The Dockerfile's `RUN` line runs under emulation for the platform
    // that is not the runner's: the workflows install the QEMU binfmt
    // handlers before `image:release`, and a local multi-arch build needs
    // them too (Docker Desktop has them).
    platforms: ["linux/amd64", "linux/arm64"],
    sbom: true,
    provenance: true,
    // All four are config because none can be derived: `package.json` is
    // `private: true` with no description and no license, and `source` must
    // never come from the git remote (a fork would publish the wrong URL,
    // permanently, on a public artifact).
    labels: {
      source: "https://github.com/alepha-dev/alepha",
      title: "Lore",
      description: "Project management and telemetry for Alepha applications.",
      licenses: "MIT",
    },
    volumes: ["/data"],
    env: {
      DATA_DIR: "/data",
      // The driver strips the `sqlite://` prefix, so this resolves to
      // `/data/lore.db`, and `NodeSqliteProvider.onStart` migrates it on
      // boot. That is what removes the operator step.
      DATABASE_URL: "sqlite:///data/lore.db",
      // Generated and persisted on first boot. A baked constant would be
      // one token-forgery key shared by every install of a public image.
      APP_SECRET_FILE: "/data/.app_secret",
      SERVER_PORT: "3000",
    },
    // ⚠️ No REGISTRATION_ALLOWED, on purpose. The image ships OPEN, like
    // the deployed instance: `bootstrapFirstUser` makes the first account
    // the administrator, and they close registration from admin in one
    // click. Shipping closed was reversed because its failure mode is
    // unrecoverable - see the comment in `AppSecurityProvider`.
  },
  // Dev ports live in the 33xx band, which `playwright.port.ts` keeps strictly
  // DISJOINT from the 4300-4999 e2e band. The two used to be the same number,
  // and a running `yarn dev` was then adopted by the e2e suite. Every app
  // without a `dev.port` binds 5173.
  dev: { port: 3303 },
  // The self-hosted image. `docker run -p 3000:3000 -v lore:/data <image>`
  // and nothing else: everything an operator would otherwise have to pass is
  // baked in `image:` above, and everything optional stays off until its env
  // var appears.
  //
  // ⚠️ It no longer costs the ordinary build anything, and no longer needs a
  // target to stay out of its way. Docker left `alepha build` entirely:
  // `yarn build` produces `dist/` and `alepha image` turns it into an image,
  // so every deploy and the self-hosted image read the same output
  // instead of one of them steering the build.
  build: {
    // ⚠️ Both slices, from one build. lore.alepha.app runs the `bun` slice in
    // a Bay stack, and the self-hosted image (ghcr.io) the `node` one. They
    // differ only in the server link, so the client bundle, the prerender and
    // the asset compression are done once and the artifact carries both.
    //
    // One universal archive (#Q5007). Order decides the primary, and node is
    // first on purpose: it is what `dist/package.json` points at, what
    // `alepha image` packages, and what a self-hosted deployer spawns. A Bay
    // deploy that asks for `bun` names that slice to Bay.
    runtime: ["node", "bun"],
    // `dist/sbom.cdx.json`, for the image's SBOM attestation (#E134). At the
    // root of `dist/`, outside `public/`: the server's static files do not
    // serve it, and `lore artifacts push` archives it like any other file.
    sbom: true,
  },
  plugins: [
    infra({
      // ⚠️ Pinned, and never a `project`: with the environment below it names
      // the Bay stack `lore/next`, whose Postgres is production's data. Any
      // other name deploys a new, empty stack. The package name says the same
      // today; this keeps a rename of the package from moving production.
      name: "lore",
      environments: {
        // lore.alepha.app and lore.alepha.dev, since 2026-12-17: the `web`
        // service of the Bay stack `lore/next` on nfo-ovh-vps-3, on Bun,
        // beside its Postgres 17 and Redis 7, behind the machine's Cloudflare
        // tunnel. `next` is the name it had as the Bay rewrite's sandbox
        // (#Q4983), kept because a new name is a new stack. Its secrets live
        // in the stack environment, so the deploy job sends only
        // SIGIL_CONFIG.
        next: bay({
          host: "ubuntu@51.255.160.17",
          stack: "lore",
          runtime: "bun",
        }),
      },
    }),
    i18n({
      // `@alepha/ui` lives at ../../../framework/packages/@alepha/ui. The i18n
      // scanner needs to see both app source and the shared UI block strings
      // to extract a complete catalog.
      //
      // And every `@lore` package (#E75): they carry no `check:i18n` of their
      // own (a workspace with no dictionary exits 2), so this run scans them,
      // one at a time because the scanner takes no glob. A package missing
      // here has its `tr()` calls unseen, and its keys reported as unused.
      scan: [
        "src",
        "../../packages/@lore/core/src",
        "../../packages/@lore/plan/src",
        "../../packages/@lore/remember/src",
        "../../packages/@lore/ship/src",
        "../../packages/@lore/plan-requirements/src",
        "../../packages/@lore/chat/src",
        "../../packages/@lore/prompts/src",
        "../../../framework/packages/@alepha/ui/src",
      ],
      dynamicPrefixes: [
        // The Machines list's presets, by status (#Q5275).
        "machines.preset.",
        // A quest usage entry's source, cost kind and split (#Q5138), by value.
        "usage.source.",
        "usage.costKind.",
        "usage.split.",
        // Admin > Users reads each realm role's description by name (#Q4775).
        "admin.role.",
        // A quest's agent assignee (#Q4353): its CLI's name, by adapter.
        "quest.agent.cli.",
        // Account kinds, providers, capabilities and statuses, and the add
        // dialog's labels and hints (#Q4666, #Q4961), by value.
        "accounts.kind.",
        "accounts.provider.",
        "accounts.capability.",
        "accounts.status.",
        "accounts.addDialog.secret.",
        "accounts.addDialog.hint.",
        // A GitLab token's scope (#Q4972), by value.
        "accounts.gitlab.tokenScope.",
        // A reference's hover card names its kind (#Q4349).
        "folios.wikilink.kind.",
        // Settings > Prompts (#Q4280): an arg's type, a check's source and
        // the editor's title, by value.
        "prompts.arg.",
        "prompts.check.",
        "prompts.editor.",
        // A pinnable page's label and a spotlight row (#Q4284), by key.
        "prompts.page.",
        // The trigger form's choices, schedules and weekdays (#Q4581).
        "prompts.trigger.schedule.",
        "prompts.trigger.when.",
        "prompts.weekday.",
        "prompts.spotlight.",
        "notifications.channels.kind.",
        "notifications.event.",
        "notifications.resource.",
        "notifications.capability.",
        "notifications.channel.",
        "notifications.form.filter.",
        "thresholds.",
        // A table folio's column types (#E144), named after the type.
        "folios.table.type.",
        // The quest preset bar: each button's label and hint, by preset key.
        "quest.presets.",
        // The epics rail (#Q3780): `epic.presets.<key>` and its `.hint`.
        "epic.presets.",
        // The assistant's tool steps (#Q3211), named after the tool.
        "assistant.tool.",
        // The assistant's confirmation cards (#Q3210), titled by tool.
        "assistant.confirm.",
        // A machine's console (#Q5091): its Metrics range and chart titles,
        // and its Ingress modes, by value.
        "machine.stats.range.",
        "machine.chart.title.",
        "machine.ingress.mode.",
        // The Reports bar (#Q2996): its period and grain, built from the value.
        "reports.filter.range.",
        "reports.filter.grain.",
        "reports.summary.line.",
        "reports.flow.bucket.",
        "reports.flow.band.",
        "reports.flow.size.",
        "reports.backlog.age.",
        "reports.team.channel.",
        "reports.team.day.",
        "reports.team.column.",
        "reports.team.sort.",
        "uptime.checksOver.",
        "uptime.kind.",
        "uptime.status.",
        "uptime.window.",
        // The dashboard tiles of #E77: tr(`dashboard.empty.${reason}`) over
        // the closed `dashboardEmptyReasonSchema` set, tr(`dashboard.badge.${code}`)
        // and tr(`dashboard.marker.${kind}`) over codes a resolver puts on a
        // row or a marker, tr(`dashboard.segment.${label}`) over the named
        // progress segments. All four are values on the wire, never literals.
        "dashboard.empty.",
        "dashboard.badge.",
        // A card's subtitle, by the key its value names (#Q4425).
        "dashboard.subtitle.",
        "dashboard.marker.",
        "dashboard.segment.",
        // tr(`dashboard.source.${key}`): a "needs you" source's "N more".
        "dashboard.source.",
        // tr(`account.notifications.category.${category}`) and its
        // `.description`. A category is a string a `$notification` template
        // registers, so the set is the DECLARATIONS: a plugin can add one
        // this app has no key for, and the page falls back to the raw
        // category name rather than rendering a blank row.
        "account.notifications.category.",
        // tr(`feedback.filter.${status}`) - pending/accepted/rejected.
        "feedback.filter.",
        // tr(`feedback.empty.detail.${status}.title` / `.body`) - the detail
        // pane's per-filter empty state. Constructed, never written out.
        "feedback.empty.detail.",
        // tr(`insights.range.${r}`) — 1d/7d/30d.
        "insights.range.",
        // tr(`insights.traffic.${t}`) — all/humans/bots, the Analytics tab's
        // population filter. `.note` under the same prefix is written out in
        // full, so it is exempted here without being hidden by it.
        "insights.traffic.",
        // tr(`insights.vitals.${key}`) — lcp/cls/inp/fcp/ttfb (Web Vitals p75 cards).
        "insights.vitals.",
        // tr(`insights.device.${d.device}`) — mobile/tablet/desktop.
        "insights.device.",
        // tr(`auth.invitation.${status}`): the six ways an invite link can
        // fail to open the register form (accountExists / invalid / expired /
        // accepted / declined / revoked). `auth.invitation.signIn` is written
        // out in full and so is not hidden by this prefix.
        "auth.invitation.",
        // tr(`activity.resource.${type}`) - the Activity table's resource
        // labels, one per `$audit` type declared in `LoreAudits`. Constructed
        // rather than written out because the set is the DECLARATIONS: a new
        // audit type reaches the page the moment it exists, and the call site
        // falls back to the raw value until somebody writes the label.
        "activity.resource.",
        // tr(`errors.origin.${origin}`) — client/server crash provenance badge.
        "errors.origin.",
        // tr(`errors.thread.event.${kind}`): one line of an error's timeline
        // per kind of triage event (#E185).
        "errors.thread.event.",
        "errors.thread.job.",
        // tr(`language.${code}`) — @alepha/ui button-language picker labels.
        "language.",
        // tr(`quest.create.estimate.unit.${unit}`) and its `.one` singular —
        // minutes/hours/days, chosen in the custom estimate popover.
        "quest.create.estimate.unit.",
        // The dashboard's Add-card panel is GENERATED from the metric
        // registry, so every one of these is constructed: the group heading
        // from `descriptor.group`, and the filter field and its options from
        // the metric's own Zod schema. Adding a metric adds keys under these
        // prefixes and touches no component.
        "dashboard.group.",
        "dashboard.filterField.",
        "dashboard.filterValue.",
        // The rank matrix is GENERATED from the `$permission` catalogue, so
        // every column heading and every group heading is constructed:
        // `tr(permission.label)` off the registry entry. Declaring a
        // permission adds keys under this prefix and touches no component.
        "permission.",
        // tr(`parameters.${path}`) - the admin Parameters tree labels every
        // node by its dotted `$parameter` path, so the set is the
        // DECLARATIONS: a new parameter is labelled by its title-cased last
        // segment until somebody writes an entry here.
        "parameters.",
        // A landing batch's status and each source's outcome, by value, on a
        // landing job's page (#Q5103).
        "jobs.landingBatch.status.",
        "jobs.landingBatch.outcome.",
      ],
    }),
  ],
});
