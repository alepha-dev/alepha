/**
 * The copy of the Alepha site's marketing pages, navigation, changelog chrome
 * and blog. The site is English only.
 */
export const siteCopy = {
  meta: {
    ecosystemTitle:
      "Alepha | Write, manage, and host your apps. Built for humans and AI.",
    ecosystemDescription:
      "Alepha is an open-source suite for building reliable software with AI while staying in control: Alepha Framework, Alepha Lore, and Alepha Bay.",
    blogTitle: "Blog",
    blogDescription:
      "Engineering dispatches, benchmarks, and release stories from Alepha.",
  },
  nav: {
    suiteName: "Alepha",
    products: "Products",
    docs: "Docs",
    blog: "Blog",
    changelog: "Changelog",
    search: "Search",
    openMenu: "Open navigation menu",
    closeMenu: "Close navigation menu",
    lightMode: "Switch to Light Mode",
    darkMode: "Switch to Dark Mode",
    githubTitle: "View repository on GitHub",
    flyoutSuiteLead:
      "Three open-source tools built in one repository. Use one or run them together.",
    flyoutOverviewCta: "Suite overview",
    flyoutProductOverview: "Overview",
    flyoutProductDocs: "Docs",
    productsList: {
      framework: {
        name: "Alepha Framework",
        short: "Framework",
        tagline: "One TypeScript framework, from database to React UI.",
      },
      lore: {
        name: "Alepha Lore",
        short: "Lore",
        tagline: "Issues, specs, releases, errors, and AI agents in one app.",
      },
      bay: {
        name: "Alepha Bay",
        short: "Bay",
        tagline: "One npm package to host your apps and AI jobs on any server.",
      },
    },
  },
  hero: {
    titleLine1: "Write, manage, and host your apps.",
    titleLine2: "One open-source suite built for AI.",
    leadBeforeFramework: "Alepha brings together a TypeScript ",
    leadBetweenFrameworkAndLore: ", a software lifecycle app called ",
    leadBetweenLoreAndBay: ", and a self-hosted server called ",
    leadAfterBay: ". Free, open source, and MIT licensed.",
    command: "npx alepha@latest init myapp",
    primaryCta: "Explore the suite",
    secondaryCta: "Read the docs",
  },
  spotFramework: {
    title: "One TypeScript framework, from database to UI.",
    lead: "Server, ORM, auth, queues, and React SSR in one consistent style. Every capability uses the same $ convention and ships with its own TypeScript source and llms.txt so coding agents read the real API.",
    primaryCta: "Explore Framework",
    docsCta: "Framework docs",
  },
  spotLore: {
    title: "Run the whole software lifecycle in one app.",
    lead: "Issues and kanban boards, technical specs, releases, user feedback, production errors, and team chat in one open-source app. Works in the browser, from the CLI, and over MCP so your AI agents share the same workspace.",
    primaryCta: "Explore Lore",
    tryCta: "Try lore.alepha.app",
    zoomLabel: "Zoom screenshot",
    closeLabel: "Close preview",
    prevLabel: "Previous screen",
    nextLabel: "Next screen",
    tabs: {
      board: {
        label: "Board",
        caption:
          "Issues, epics, and kanban boards shared by humans and agents.",
        dark: "/screenshots/lore/board-dark.png",
        light: "/screenshots/lore/board-light.png",
      },
      specs: {
        label: "Specs",
        caption:
          "Linked technical documents, tables, and requirements in a versioned tree.",
        dark: "/screenshots/lore/folios-dark.png",
        light: "/screenshots/lore/folios-light.png",
      },
      errors: {
        label: "Errors",
        caption:
          "Production errors, uptime probes, and deployed instances in one view.",
        dark: "/screenshots/lore/errors-dark.png",
        light: "/screenshots/lore/errors-light.png",
      },
      releases: {
        label: "Releases",
        caption:
          "Release notes, shipped issues, and quality reports generated from real work.",
        dark: "/screenshots/lore/releases-dark.png",
        light: "/screenshots/lore/releases-light.png",
      },
    },
  },
  spotBay: {
    title: "Turn any Linux VPS into your own platform.",
    lead: "One npm package that deploys your apps and runs isolated AI jobs over SSH. Automatic HTTPS, Docker containers, zero-downtime rollbacks, and verified S3 backups included.",
    installCmd: "curl -sSL https://alepha.dev/bay/install.sh | sh",
    primaryCta: "Explore Bay",
    docsCta: "Bay docs",
    caption:
      "Process supervision, Let's Encrypt TLS, memory limits, and S3 backups from one npm package.",
  },
  lorePage: {
    heroTitle: "Alepha Lore",
    heroSub: "Software projects for teams and agents.",
    heroLead:
      "Track issues and specs, publish releases, monitor production errors, and collaborate in project chat rooms. Everything works identically in the browser, the lore CLI, and over MCP.",
    selfHostCmd:
      "docker run -p 3000:3000 -v lore:/data ghcr.io/alepha-dev/lore",
    tryCta: "Try lore.alepha.app",
    docsCta: "Read Lore docs",
    selfHostCta: "Self-hosting guide",
    plan: {
      title: "Plan the work where the team already looks",
      lead: "Quests are the units of work: what has to change, who is on it and how far along it is, with its discussion and its commits. Group them in epics, ship them in releases, and work them from a list or a board.",
      lead2:
        "Your code stays on GitHub. Name the repository and Lore links every quest to its commits and pull requests.",
      label: "Planning screens",
      shots: {
        board: {
          label: "Board",
          caption: "The board: quests by status, moved from column to column.",
        },
        quests: {
          label: "List",
          caption:
            "Every quest, searched and filtered by status, area, tag, release, epic and assignee.",
        },
        quest: {
          label: "Quest",
          caption:
            "One quest: what has to change, its objectives, its discussion and the commits that went with it.",
        },
        epic: {
          label: "Epic",
          caption:
            "An epic: its plan, its quests and its progress, until it ends.",
        },
        releases: {
          label: "Releases",
          caption:
            "What is due to ship in each version, and its changelog once it is published.",
        },
      },
    },
    remember: {
      title: "Write it down once",
      lead: "Folios are the project's memory: notes in Markdown or tables of typed rows, filed in a tree and linked to the work. Decisions and their reasons, runbooks, conventions: what the next person, or the next agent session, should not have to rediscover.",
      lead2:
        "Requirements, use cases and personas sit beside them, and a matrix shows which requirement is verified and which is not.",
      label: "Knowledge screens",
      shots: {
        folios: {
          label: "Folios",
          caption:
            "The workspace: the tree, the document and its links, with every version kept.",
        },
        table: {
          label: "Table",
          caption:
            "A table folio: typed rows you sort, filter and change one at a time.",
        },
        calendar: {
          label: "Calendar",
          caption:
            "The same kind of folio shown as a month, its rows laid out by date.",
        },
        matrix: {
          label: "Traceability",
          caption:
            "Requirements against use cases: verified, failing, never run, or verified by nothing yet.",
        },
      },
    },
    agents: {
      title: "Your agent works the same queue",
      sub: "Lore is an MCP server. A coding agent reads the project's folios before it starts, picks up a quest, ticks its objectives and writes down what it learned, in the same place your team works.",
      connectTitle: "Connected as you",
      connectNote:
        "Your browser asks you to approve the connection once. From then on the agent is you, with your rank in each project.",
      limitsTitle: "Never more than you",
      limits: [
        "no instance administration",
        "no API keys",
        "no account settings",
      ],
      limitsNote:
        "Every call goes through the same rank and capability checks as a click in the browser, even when you are an administrator.",
      cliTitle: "The same, from a terminal",
      cliNote: "Every MCP tool has its lore command, for a shell or a CI job.",
      jobsTitle: "Run on your own machine",
      jobs: ["Work on this quest", "Review this epic", "Triage the inbox"],
      jobsNote:
        "A prompt can run as a job on one of your hosts: Claude Code, GitHub Copilot CLI, Antigravity, or Codex, started by Lore, its log on the job's page. It signs in with an agent account Lore holds (kept out of its log) or with a host sign-in.",
    },
    ship: {
      title: "Production writes to the backlog",
      lead: "Errors from your apps, failed healthchecks and failed verification runs land in one inbox, counted: the same crash a thousand times is one row. Forward one to a quest and it joins the work.",
      lead2:
        "Healthchecks watch any address, whatever runs behind it. Feedback gives your users a form, and an accepted report becomes quests.",
      label: "Production screens",
      shots: {
        errors: {
          label: "Errors",
          caption:
            "The inbox: each distinct failure once, the highest count first, with its app and when it was last seen.",
        },
        thread: {
          label: "Error",
          caption:
            "One error: its stack, its reports and the team's discussion, until someone resolves it or forwards it to a quest.",
        },
        healthchecks: {
          label: "Uptime",
          caption:
            "Healthchecks on any address: uptime over 24 hours and a strip of the recent checks.",
        },
        analytics: {
          label: "Analytics",
          caption:
            "What an app reports: its traffic and its pages, beside its errors.",
        },
        feedback: {
          label: "Feedback",
          caption:
            "Reports from your users, accepted into quests or rejected with a reply.",
        },
      },
    },
    closingTitle: "Run it yourself in one command",
    closingSub:
      "One Docker image, with no database to install and no environment variable to set, for amd64 and arm64. MIT licensed, in the same public repository as the framework and Bay. Or start right now on lore.alepha.app.",
  },
  bayPage: {
    heroTitle: "Alepha Bay",
    heroSub: "Your own VPS, without the yak shaving.",
    heroLead:
      "One npm package, run by the Bun it pins, acting as your reverse proxy, deployer, container supervisor, backup scheduler, and AI job runner on any Linux machine.",
    installCmd: "curl -sSL https://alepha.dev/bay/install.sh | sudo sh",
    docsCta: "Read Bay docs",
    securityCta: "Security model",
    consoleTitle: "Inspect everything over SSH.",
    consoleSub:
      "The bay commands talk to one local control socket. List the apps, restore-test their backups, and see the workspaces of the AI jobs, without running a separate monitoring stack.",
    views: {
      status: {
        label: "bay apps list",
        caption:
          "Every app with its state, its release and its domain. bay apps status shows one in full: its replicas, its memory limit, its last request.",
      },
      backups: {
        label: "bay apps backup",
        caption:
          "Every SQLite database is snapshotted online with VACUUM INTO, uploaded to your bucket with its SHA-256, and restore-tested.",
      },
      jobs: {
        label: "bay runners workspaces",
        caption:
          "AI jobs run as a Unix user of their own, never root, each in a workspace Bay prepares. A job that changes code gets a git worktree to itself.",
      },
    },
    securityTitle: "No open admin port. No bearer token.",
    securityLead:
      "A control API that deploys containers is root-equivalent. Instead of exposing an HTTP admin port or sharing long-lived tokens, Bay listens only on a local Unix socket protected by Linux file permissions.",
    securityRows: [
      {
        label: "Control API",
        value: "/run/bay/control.sock (0660)",
        detail:
          "Reached over SSH only. Members of the bay-control group deploy; nobody else can connect.",
      },
      {
        label: "App Isolation",
        value: "Read-only Docker containers",
        detail:
          "Each instance runs in its own container with memory caps, isolated .env (0600), and health-gated rollback.",
      },
      {
        label: "Lore Connector",
        value: "Outbound WSS · 20 fixed verbs",
        detail:
          "Optional connection dials out from the host. No shell commands, no arbitrary paths, and downgrades are refused.",
      },
    ],
    deploy: {
      title: "An artifact goes in, an HTTPS URL comes out",
      lead: "alepha build already writes the artifact. alepha deploy sends it to the host over SSH, and Bay unpacks it, provisions its database, APP_SECRET and .env, and starts the new release beside the old one.",
      lead2:
        "Traffic switches only once the new release answers its health check, and Bay keeps watching it for two minutes, rolling back if it dies. An app that is just a Docker image deploys the same way.",
      terminalTitle: "a deploy",
      caption:
        "A deploy, step by step: the old release keeps serving until the new one is healthy.",
    },
    stacks: {
      title: "Your services beside your apps",
      lead: "A stack is a Compose file Bay runs as one unit: an app and what it needs, such as Postgres or Redis, each environment isolated from the others.",
      lead2:
        "Bay routes it, keeps its variables and backs up the services you mark, with the same commands as a lone app.",
      caption:
        "A stack: Postgres, backed up by Bay, and Redis, beside the app Bay routes.",
    },
    lore: {
      title: "Lore can drive it, if you let it",
      sub: "Enroll a host and Lore shows its apps, releases, backups and certificates, and can act on it from the browser, within a fixed list of verbs. Without Lore, Bay works the same.",
      enrollTitle: "One line to enroll",
      enrollNote:
        "The host dials out to Lore over a WebSocket and keeps the connection open. Nothing on the machine listens for Lore.",
      verbsTitle: "Twenty verbs, nothing else",
      verbs: ["restart", "deploy", "backup", "logs", "restore", "upgrade"],
      verbsMore: "and 14 more",
      verbsNote:
        "No verb takes a path, a shell command or an argument list. That list is the whole of what Lore can ask of the machine.",
      jobsTitle: "Agent jobs on your hardware",
      jobsNote:
        "Claude Code, GitHub Copilot CLI, Antigravity, or Codex, run once to an exit under a deadline, in a workspace Bay prepares. It signs in with the agent account Lore sends (which Bay keeps out of the log) or the host's own sign-in.",
      inventoryTitle: "Lore sees the host",
      inventory: ["host load", "apps and releases", "backups", "certificates"],
      inventoryNote:
        "Bay sends its inventory when it connects, and Lore's console shows every host you enrolled.",
    },
    closingTitle: "Install it in one command",
    closingSub:
      "On any Linux machine with Docker and systemd. One npm package, MIT licensed, in the same public repository as the framework and Lore.",
    installGuideCta: "Installation guide",
    cliRefCta: "CLI reference",
  },
  pulse: {
    title: "Shipped from one repository.",
    sub: "Framework, Lore, and Bay live together, test together on every pull request, and ship under one shared version tag.",
    releaseHeading: "Latest release",
    viewChangelog: "All releases",
    changesCountSuffix: "changes",
    scopeBreakdownLabel: "Distribution across recent releases",
    journalHeading: "Journal (EN & FR)",
    readJournal: "Open journal",
    sampleBadge: "Sample draft",
    closingTitle: "Free, open source, and MIT licensed.",
    closingSub:
      "Nothing here is a crippled tier of a cloud product. Clone the repository, run Lore and Bay on your own machine, or start with a single command.",
  },
  blogPreview: {
    title: "Blog",
    backHome: "Back to Alepha",
    latest: "Latest",
    articles: "Articles",
    everything: "Everything",
    releases: "Releases",
    release: "Release",
    search: "Search posts",
    postOne: "post",
    postMany: "posts",
    empty: "No post matches.",
    onThisPage: "On this page",
    previous: "Previous",
    next: "Next",
    notFound: "Article not found",
  },
  suiteHero: {
    lead: "Open-source tools to build, run and manage your apps.",
  },
  footer: {
    tagline: "Write, manage, and host your apps under your control.",
    license: "MIT Licensed · Open Source",
    columns: {
      suite: "Suite",
      resources: "Documentation",
      community: "Links",
    },
  },
};

export type SiteCopy = typeof siteCopy;
