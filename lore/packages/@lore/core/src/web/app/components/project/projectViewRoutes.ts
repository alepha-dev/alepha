/**
 * The route-name tables `ProjectView` reads to shape the shell around the
 * page that is open: which run full width, and where each section's breadcrumb climbs back to.
 *
 * Route names are plain strings here with nothing in the type system tying
 * them to the route table, so a `$page` added to a router and left out of
 * one of these sets is not a compile error. It is a page that renders in the
 * centred column while its siblings run full width, a sidebar that stops
 * highlighting, and a crumb that goes dead. That is how the Explore tab
 * shipped (quest #1689), which is why these live in their own module: the
 * spec beside it walks the router and refuses the next half-registered tab.
 */

/**
 * The per-app page and its tabs.
 *
 * Every tab declared under `projectApp` in `DeployRouter` belongs here, and
 * `projectViewRoutes.spec.ts` checks that it is. The set drives the width of
 * the page, the highlighted app in the sidebar and the app's own breadcrumb
 * leaf, so a tab missing from it breaks all three at once and silently.
 */
export const ROUTES_APP = new Set([
  "projectApp",
  "app",
  "appUptime",
  "projectApps",
  // The bare `/apps/:app` hop. It redirects in its loader and never paints,
  // but it is a route the shell can be asked about for one tick, and a page
  // that is not in this set renders in the centred column with the sidebar
  // unhighlighted - visible as a flash on a slow read.
  "projectAppRedirect",
  "appAnalytics",
  "appAnalyticsDimension",
  "appVitals",
  "appErrors",
  "appDeploy",
  "appBackups",
  "appEnvironment",
  "appSettings",
]);

/**
 * The settings shell and every page under it.
 *
 * Full width since #Q2565, like Reports: a plate over route tabs that owns
 * its own scroll, where it used to be a centred column with a second nav
 * rail. `projectViewRoutes.spec.ts` walks the router and fails when a page
 * under `projectSettings` is missing from the label table this feeds.
 */
/**
 * A stack environment's page and its tabs (#Q4808): a plate over route tabs,
 * as an app's is. The layout, the bare URL's redirect, then one per tab.
 */
export const ROUTES_STACK = [
  "projectStackEnvironment",
  "stackEnvironment",
  "stackServices",
  "stackDeploys",
  "stackRevisions",
  "stackRoutes",
  "stackVariables",
  "stackVolumes",
  "stackBackups",
  "stackSettings",
];

/**
 * A machine's console and its tabs (#Q5091), a page of the project: they
 * read "Machines" in the crumb and climb back to Settings > Machines.
 */
export const ROUTES_MACHINE = [
  "machine",
  "machineOverview",
  "machineApps",
  "machineIngress",
  "machineMetrics",
  "machineRunners",
  "machineCommands",
  "machineSettings",
];

/**
 * The code browser's pages (#E167, #E219): every one reads "Code" in the crumb,
 * and a repository's climbs back to the list.
 */
export const ROUTES_CODE = [
  "projectCode",
  "projectCodeRepo",
  "codeRepoHome",
  "codeRepoTree",
  "codeRepoBlob",
  "codeRepoCommits",
  "codeRepoCommit",
  "codeRepoBranches",
  "codeRepoTags",
  "codeRepoCompare",
  "codeRepoBlame",
  "codeRepoPulls",
  "codeRepoPull",
  "codeRepoCiRun",
];

export const ROUTES_SETTINGS = new Set([
  "projectSettings",
  "projectSettingsBanner",
  "projectSettingsCapabilities",
  "projectSettingsMembers",
  "projectSettingsRanks",
  "projectSettingsNotifications",
  "projectSettingsNotificationChannels",
  "projectSettingsWork",
  "projectSettingsAreas",
  "projectSettingsArea",
  "projectSettingsBoard",
  "projectSettingsTagColors",
  "projectSettingsFeedback",
  "projectSettingsEntries",
  "projectSettingsRequirements",
  "projectSettingsQuality",
  "projectSettingsCi",
  "projectSettingsPipelines",
  "projectSettingsPipelineRuns",
  "projectSettingsPipelineRun",
  "projectSettingsPipelineOptions",
  "projectSettingsPrompts",
  "projectSettingsPromptJobs",
  "projectSettingsKnowledge",
  "projectSettingsMachines",
  "projectSettingsAccounts",
  // The old Accounts path, a redirect since #Q4961, still a settings page.
  "projectSettingsAgentAccounts",
  // Ship's page under Plan's section (#Q3703), missed here until #Q4063:
  // it rendered in the centred column under a "Plan" crumb.
  "projectSettingsErrors",
  // Chat's bots (#E170), own Settings section since #Q5612, plus legacy
  // redirects from Members (#Q5262) and Hosts (#Q4935).
  "projectSettingsBots",
  "projectSettingsBotsUnderMembers",
  "projectSettingsBotsUnderHosts",
]);

export const ROUTES_FULL_WIDTH = new Set([
  "projectMonitor",
  // Stacks (#E79): tables of services, deploys and revisions, laid out from
  // the space they are given.
  "projectStacks",
  ...ROUTES_STACK,
  ...ROUTES_MACHINE,
  // The project's landing page since #Q2104. Full width because it is a grid
  // that lays its own columns out from the space it is given (`auto-fill` over
  // a container query), and a centred 1024px column would both cap the tiles
  // and leave the project background down either side of the page you open on.
  "projectDashboard",
  // The same page, on a named dashboard (#Q3300).
  "projectDashboardNamed",
  // Full width because it is a feed of one column of rows plus a filter bar,
  // and a centred column would leave the background down both sides. It moved
  // to `/activity` with the same treatment; the entry is keyed by route NAME,
  // so the path change touched nothing here.
  "projectActivity",
  // The quests table, whose presets rail sits at its left: it fills the
  // width the way it did beside the quest log it replaced.
  "projectQuests",
  "projectQuest",
  "projectEpics",
  "projectEpic",
  "projectReleases",
  // The release view is a full-width plate over four tabs, and it owns its
  // own scroll: the plate stays put while a tab body scrolls under it. Capped
  // and centred, the plate would sit in a 1024px column with a gutter down
  // both sides and the artifact table would lose the width it is built for.
  "projectRelease",
  // Reports, for the same reason as the release view above and on the same
  // layout since #1693: a full-width plate over tabs that owns its own scroll.
  // Capped, the plate sat in a centred column with the project background down
  // both sides, and the OUTER container kept `overflow-auto`, so the whole
  // page scrolled instead of the tab body under a plate that should stay put
  // (feedback #2079, at 1920x929).
  //
  // The shell is listed alongside the four leaves although `ProjectView` only
  // ever reads the active leaf: a set that names four of the five is a trap
  // for whoever adds the sixth.
  "projectReports",
  "reportsSummary",
  "reportsFlow",
  "reportsBacklog",
  "reportsPlanning",
  "reportsSupport",
  "reportsKnowledge",
  "reportsDelivery",
  "reportsQuests",
  "reportsTeam",
  "reportsMembers",
  "reportsQuality",
  "projectArtifacts",
  "projectArtifact",
  "projectFolios",
  "projectFoliosNew",
  "projectFoliosFolio",
  "projectFeedback",
  "projectErrors",
  // One error's page (#E185): the quest view's two-column shell, a main
  // column and a rail that each own their scroll.
  "projectError",
  // The same shape as its two neighbours above, and it was missing
  // (feedback #P2129): capped, the message table sat in a ~900px column with
  // the project background down both sides while Message truncated inside
  // it. Nothing in `ProjectInbox` constrained the width - this set is where
  // that decision lives.
  "projectQuestGraph",
  // Plan's Requirements (#E153): three list pages that own their scroll,
  // and the persona and use case pages. Not the test book: a centred
  // document with no scroll of its own, which the shell scrolls.
  "projectRequirements",
  "projectUseCases",
  "projectPersonas",
  "projectPersona",
  "projectUseCase",
  // Chat (#E161): an inbox beside a conversation, laid out from the width
  // it is given.
  "projectChat",
  "projectChatRoom",
  // Agents (#E234, #Q5579): sessions in the sidebar, conversation and
  // inspector on Folio workspace panes.
  "projectAgents",
  "projectAgentNew",
  "projectAgentConversation",
  // An agent job (#Q4295): a detail page with an aside, whose transcript,
  // raw log and prompt each scroll inside their pane. Capped, it sat in a
  // centred column whose outer wrapper scrolled the aside and the tabs away
  // (feedback #P2480 and #P2482, at 1920x929).
  "projectJob",
  // A prompt (#Q4326): the same detail layout as a job.
  "projectPrompt",
  // Build's code browser (#E167, #E219): the repository list and a repository's
  // plate over its tabs, laid out from the width they are given.
  ...ROUTES_CODE,
  ...ROUTES_APP,
  ...ROUTES_SETTINGS,
]);

/**
 * The list route a section's breadcrumb crumb climbs back to, keyed by the
 * route currently open. A section whose crumb has no entry here renders as
 * plain text, which is why "Epics" used to be a dead label on an epic page.
 *
 * The three folio routes all map to the folio root, and `projectFolios` maps
 * to itself on purpose: a deep directory is that same route carrying a `?dir=`
 * query, so treating it as "the page you are already on" and dropping the link
 * would strand the user inside the tree, the opposite of what the link is for.
 *
 * `projectEpics` is deliberately absent for the mirror-image reason: the epic
 * list has no such nested state, so on the list itself the crumb is the open
 * page and should stay inert.
 *
 * Apps have one, `projectApps`, which is why the "Apps" crumb on an app page
 * is a link rather than the dead text it used to render as. It is no longer the
 * ONLY door: since #1771 the sidebar's Apps entry points at the list too, the
 * disclosure group with one child per app having been collapsed. Both lead to
 * the same page, which is the point - the list is the search surface.
 */
export const SECTION_HREF_ROUTES: Record<
  string,
  | "projectFolios"
  | "projectEpics"
  | "projectQuests"
  | "projectApps"
  | "projectErrors"
  | "projectArtifacts"
  | "projectStacks"
  | "projectSettingsPromptJobs"
  | "projectSettingsPrompts"
  | "projectReleases"
  | "projectRequirements"
  | "projectUseCases"
  | "projectPersonas"
  | "projectCode"
> = {
  projectFolios: "projectFolios",
  projectFoliosNew: "projectFolios",
  projectFoliosFolio: "projectFolios",
  // `projectChatRoom`, `projectAgentNew`, and `projectAgentConversation` are
  // deliberately absent (#Q5637): on desktop, `/chat` and `/agents` redirect
  // right back to the active room or session because the sidebar owns switching,
  // so their middle section crumbs stay inert.
  projectEpic: "projectEpics",
  projectQuest: "projectQuests",
  // An error's page climbs back to the inbox (#E185).
  projectError: "projectErrors",
  projectQuestGraph: "projectQuests",
  projectRelease: "projectReleases",
  // A persona or a use case climbs back to the list page that holds it
  // (#E153): the trail reads "Acme > Use cases > #U7", as an epic's reads
  // "Acme > Epics > #E2".
  projectPersona: "projectPersonas",
  projectUseCase: "projectUseCases",
  projectRequirementsTestBook: "projectRequirements",
  // A monitor belongs to an app (#Q3657): its crumb climbs to Apps.
  projectMonitor: "projectApps",
  // A stack environment's crumb climbs back to the Stacks list (#E79).
  ...Object.fromEntries(
    ROUTES_STACK.map((route) => [route, "projectStacks" as const]),
  ),
  // A job's and a prompt's first crumb climb back to Settings >
  // Prompts (#Q4281, #Q4326); their whole trail is `SECTION_TRAILS` below.
  projectJob: "projectSettingsPrompts",
  projectPrompt: "projectSettingsPrompts",
  projectApp: "projectApps",
  projectAppRedirect: "projectApps",
  app: "projectApps",
  appUptime: "projectApps",
  appAnalytics: "projectApps",
  appAnalyticsDimension: "projectApps",
  appVitals: "projectApps",
  appErrors: "projectApps",
  projectArtifact: "projectArtifacts",
  appDeploy: "projectApps",
  appBackups: "projectApps",
  appEnvironment: "projectApps",
  appSettings: "projectApps",
  ...Object.fromEntries(
    ROUTES_MACHINE.map((route) => [route, "projectSettingsMachines" as const]),
  ),
  ...Object.fromEntries(
    ROUTES_CODE.filter((route) => route !== "projectCode").map((route) => [
      route,
      "projectCode" as const,
    ]),
  ),
};

export const SECTION_LABEL_KEYS: Record<string, string> = {
  // `/uptime` only redirects to Apps now (#Q3657).
  projectUptime: "project.menu.apps",
  projectMonitor: "project.menu.apps",
  projectStacks: "stacks.title",
  ...Object.fromEntries(ROUTES_STACK.map((route) => [route, "stacks.title"])),
  // Ship's Workflows (#Q4366): a leaf and its section, like Stacks.
  projectWorkflows: "project.menu.workflows",
  // The first crumb of their trail: see `SECTION_TRAILS` below.
  projectJob: "prompts.title",
  projectPrompt: "prompts.title",
  // ⚠️ A leaf and the whole section, so it is deliberately absent from
  // `SECTION_HREF_ROUTES` above: an href there would link the page to itself.
  // Same reading as `projectActivity` below.
  projectDashboard: "project.menu.dashboard",
  // The same leaf on a named dashboard (#Q3300), inert for the same reason.
  projectDashboardNamed: "project.menu.dashboard",
  // Deliberately absent from `SECTION_HREF_ROUTES` above: Activity is a
  // leaf with no detail route under it, so its crumb is the open page and
  // stays inert, the same reading as `projectQuests` on the list itself.
  projectActivity: "project.menu.activity",
  projectQuests: "project.menu.quests",
  // The layout both Quests tabs render under.
  projectQuestsLayout: "project.menu.quests",
  projectQuest: "project.menu.quests",
  // ⚠️ It had NO entry until #Q2104, so the questline page's crumb read
  // "Alepha" and stopped where every sibling reads "Alepha > Something". It
  // was invisible because no spec walked the project shell's children; one
  // does now, and this is what it found. A bug rather than an exemption:
  // `/quests/:shortId/graph` is a page under Quests exactly as `projectQuest`
  // is, so it takes the same label and the same crumb href.
  projectQuestGraph: "project.menu.quests",
  // The Board tab of the Quests page: the trail reads "Quests", as the
  // sidebar's one entry does, and the tab says which view.
  projectEpics: "project.menu.epics",
  projectEpic: "project.menu.epics",
  projectReleases: "project.menu.releases",
  projectRelease: "project.menu.releases",
  projectRequirements: "project.menu.requirements",
  projectUseCases: "project.menu.useCases",
  projectPersonas: "project.menu.personas",
  projectPersona: "project.menu.personas",
  projectUseCase: "project.menu.useCases",
  projectRequirementsTestBook: "project.menu.requirements",
  projectReports: "project.menu.reports",
  reportsSummary: "project.menu.reports",
  reportsFlow: "project.menu.reports",
  reportsBacklog: "project.menu.reports",
  reportsPlanning: "project.menu.reports",
  reportsSupport: "project.menu.reports",
  reportsKnowledge: "project.menu.reports",
  reportsDelivery: "project.menu.reports",
  reportsQuests: "project.menu.reports",
  reportsTeam: "project.menu.reports",
  reportsMembers: "project.menu.reports",
  projectArtifacts: "project.menu.artifacts",
  projectArtifact: "project.menu.artifacts",
  projectChat: "project.menu.chat",
  projectChatRoom: "project.menu.chat",
  projectAgents: "project.mode.agents",
  projectAgentNew: "project.mode.agents",
  projectAgentConversation: "project.mode.agents",
  projectFolios: "project.menu.folios",
  projectFoliosNew: "project.menu.folios",
  projectFoliosFolio: "project.menu.folios",
  projectFeedback: "project.menu.feedback",
  projectErrors: "project.menu.errors",
  projectError: "project.menu.errors",
  projectApps: "project.menu.apps",
  appUptime: "project.menu.apps",
  projectApp: "project.menu.apps",
  projectAppRedirect: "project.menu.apps",
  app: "project.menu.apps",
  appAnalytics: "project.menu.apps",
  appAnalyticsDimension: "project.menu.apps",
  appVitals: "project.menu.apps",
  appErrors: "project.menu.apps",
  appDeploy: "project.menu.apps",
  appBackups: "project.menu.apps",
  appEnvironment: "project.menu.apps",
  appSettings: "project.menu.apps",
  ...Object.fromEntries(
    [...ROUTES_SETTINGS].map((route) => [route, "project.menu.settings"]),
  ),
  ...Object.fromEntries(
    ROUTES_MACHINE.map((route) => [route, "project.settings.nav.machines"]),
  ),
  ...Object.fromEntries(
    ROUTES_CODE.map((route) => [route, "project.menu.code"]),
  ),
};

/**
 * One section crumb of a trail that {@link SECTION_TRAILS} spells out: its
 * label, and the list it climbs back to (none for the page that is open).
 */
export interface SectionTrailStep {
  labelKey: string;
  route?: string;
}

/**
 * Pages whose section is more than one crumb, written out in full (#Q4582):
 * for these the trail is the project, these crumbs, then the page's own
 * leaf, with no section from {@link SECTION_LABEL_KEYS} and no Settings
 * section, which would read "Settings" or put Jobs before Prompts. Prompts
 * and their jobs read as one section, Prompts, whose Jobs is a part:
 * "Acme › Prompts", "Acme › Prompts › Work on loose quests", "Acme ›
 * Prompts › Jobs" and "Acme › Prompts › Jobs › Triage feedback and errors".
 */
export const SECTION_TRAILS: Record<string, SectionTrailStep[]> = {
  projectSettingsPrompts: [{ labelKey: "prompts.title" }],
  projectPrompt: [
    { labelKey: "prompts.title", route: "projectSettingsPrompts" },
  ],
  projectSettingsPromptJobs: [
    { labelKey: "prompts.title", route: "projectSettingsPrompts" },
    { labelKey: "jobs.title" },
  ],
  projectJob: [
    { labelKey: "prompts.title", route: "projectSettingsPrompts" },
    { labelKey: "jobs.title", route: "projectSettingsPromptJobs" },
  ],
  projectSettingsPipelines: [{ labelKey: "project.settings.nav.pipelines" }],
  projectSettingsPipelineRuns: [
    {
      labelKey: "project.settings.nav.pipelines",
      route: "projectSettingsPipelines",
    },
    { labelKey: "project.settings.tab.pipelineRuns" },
  ],
  projectSettingsPipelineRun: [
    {
      labelKey: "project.settings.nav.pipelines",
      route: "projectSettingsPipelines",
    },
    {
      labelKey: "project.settings.tab.pipelineRuns",
      route: "projectSettingsPipelineRuns",
    },
  ],
  projectSettingsPipelineOptions: [
    {
      labelKey: "project.settings.nav.pipelines",
      route: "projectSettingsPipelines",
    },
    { labelKey: "project.settings.tab.pipelineOptions" },
  ],
};
