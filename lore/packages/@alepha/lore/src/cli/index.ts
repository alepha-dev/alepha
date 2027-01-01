import { $module } from "alepha";
import type { EnvironmentDescriptor } from "alepha/cli/infra-lib";
import { AlephaServerLinksClient } from "alepha/server/links";

import { LoreAdapter } from "./adapters/LoreAdapter.ts";
import { AlephaLoreDeploy } from "./AlephaLoreDeploy.ts";
import { AccountCommand } from "./commands/AccountCommand.ts";
import { AgentCommand } from "./commands/AgentCommand.ts";
import { AppInstanceCommand } from "./commands/AppInstanceCommand.ts";
import { AppsCommand } from "./commands/AppsCommand.ts";
import { AreaCommand } from "./commands/AreaCommand.ts";
import { ArtifactCommand } from "./commands/ArtifactCommand.ts";
import { AttachmentCommand } from "./commands/AttachmentCommand.ts";
import { BotCommand } from "./commands/BotCommand.ts";
import { BuildCommand } from "./commands/BuildCommand.ts";
import { ChannelCommand } from "./commands/ChannelCommand.ts";
import { ChatCommand } from "./commands/ChatCommand.ts";
import { CiCommand } from "./commands/CiCommand.ts";
import { CodeCommand } from "./commands/CodeCommand.ts";
import { CommitsCommand } from "./commands/CommitsCommand.ts";
import { DashboardCommand } from "./commands/DashboardCommand.ts";
import { DeployCommand } from "./commands/DeployCommand.ts";
import { DirectoryCommand } from "./commands/DirectoryCommand.ts";
import { EpicCommand } from "./commands/EpicCommand.ts";
import { ErrorCommand } from "./commands/ErrorCommand.ts";
import { EventCommand } from "./commands/EventCommand.ts";
import { ExportCommand } from "./commands/ExportCommand.ts";
import { FeedbackCommand } from "./commands/FeedbackCommand.ts";
import { FolioCommand } from "./commands/FolioCommand.ts";
import { GitHubCommand } from "./commands/GitHubCommand.ts";
import { InboxCommand } from "./commands/InboxCommand.ts";
import { JobCommand } from "./commands/JobCommand.ts";
import { LoginCommand } from "./commands/LoginCommand.ts";
import { MachineCommand } from "./commands/MachineCommand.ts";
import { MonitorCommand } from "./commands/MonitorCommand.ts";
import { PersonaCommand } from "./commands/PersonaCommand.ts";
import { ProjectCommand } from "./commands/ProjectCommand.ts";
import { PromptCommand } from "./commands/PromptCommand.ts";
import { QualityCommand } from "./commands/QualityCommand.ts";
import { QuestCommand } from "./commands/QuestCommand.ts";
import { RegistryCommand } from "./commands/RegistryCommand.ts";
import { ReleaseCommand } from "./commands/ReleaseCommand.ts";
import { RepoCommand } from "./commands/RepoCommand.ts";
import { RequirementCommand } from "./commands/RequirementCommand.ts";
import { RootCommand } from "./commands/RootCommand.ts";
import { SecretsCommand } from "./commands/SecretsCommand.ts";
import { SessionCommand } from "./commands/SessionCommand.ts";
import { SigilCommand } from "./commands/SigilCommand.ts";
import { StackCommand } from "./commands/StackCommand.ts";
import { SubscriptionCommand } from "./commands/SubscriptionCommand.ts";
import { ThresholdCommand } from "./commands/ThresholdCommand.ts";
import { UseCaseCommand } from "./commands/UseCaseCommand.ts";
import { WorkflowCommand } from "./commands/WorkflowCommand.ts";
import type { LoreEnvironmentOptions } from "./schemas/loreEnvironmentOptions.ts";
import { AttachmentDownloader } from "./services/AttachmentDownloader.ts";
import { AttachmentUploader } from "./services/AttachmentUploader.ts";
import { BuildReportReader } from "./services/BuildReportReader.ts";
import { LoreCodeImport } from "./services/LoreCodeImport.ts";
import { LoreGitCredentials } from "./services/LoreGitCredentials.ts";
import { LoreOutput } from "./services/LoreOutput.ts";
import { LoreReferences } from "./services/LoreReferences.ts";
import { LoreRefusals } from "./services/LoreRefusals.ts";
import { LoreStackBundler } from "./services/LoreStackBundler.ts";
import { LoreStackService } from "./services/LoreStackService.ts";
import { ProjectExporter } from "./services/ProjectExporter.ts";
import { QualityReportReader } from "./services/QualityReportReader.ts";

// ---------------------------------------------------------------------------

/**
 * What the `lore` binary is made of.
 *
 * The other half of this package reports from a running app; this half is what
 * a pipeline runs. It lives here rather than in `alepha/cli` because Lore is a
 * superset of Alepha and no Lore code belongs inside the framework, and it is
 * a subpath rather than a package of its own so that both halves share one
 * answer to "where is Lore, and how do I authenticate to it".
 *
 * ```bash
 * npm i -g "@alepha/lore"
 * lore login
 * lore quality push -p alepha
 * ```
 *
 * ## ⚠️ Top-level commands, and no root of its own
 *
 * Every command registers at the top level (`commandSurface.spec.ts` lists
 * them), because the binary IS the root. A `lore` command inside a
 * `lore` binary reads `lore lore quality push`.
 *
 * That also means nothing here may inject a command from `alepha/cli`:
 * `Alepha.inject` registers the module that declares a service, so one such
 * injection would hand this container every Alepha CLI command under a second
 * name. `commandSurface.spec.ts` is what keeps that true.
 *
 * The project comes from `-p`, and the secret from `LORE_API_KEY`. No
 * credential ever lands in a committed file.
 *
 * ## Why `AlephaServerLinksClient` and not `AlephaServer`
 *
 * `$client` resolves an action against a registry, and in a CLI that registry
 * has to be fetched from the remote. `AlephaServerLinksClient` carries the
 * primitive and the provider that fetches it, and nothing that serves:
 * registering `AlephaServer` here would give a command-line tool an HTTP
 * listener that binds a port.
 *
 * ⚠️ This subpath carries no `browser` export condition, on purpose. A bundler
 * that resolves it has wandered somewhere it does not belong, and should fail
 * on the first `node:` import rather than be handed a stub.
 *
 * @module alepha.lore.cli
 */
export const AlephaLoreCli = $module({
  name: "alepha.lore.cli",
  // ⚠️ The deploy path's services are declared in `AlephaLoreDeploy`, not
  // here, so the infra adapter can inject them without registering this
  // module and its twelve commands. See that module's doc.
  imports: [AlephaServerLinksClient, AlephaLoreDeploy],
  services: [
    QualityReportReader,
    BuildReportReader,
    // ⚠️ None of the services below is re-exported. Each names, directly or
    // through what it injects, a type from the private `lore` workspace, and
    // an exported signature carrying one would put that workspace in the
    // published `.d.ts`. `scripts/check-dts.ts` fails the build if it does.
    //
    // `AttachmentUploader` is in this group and `ArtifactUploader` (declared
    // in `AlephaLoreDeploy`) is not, which is the difference between them
    // worth seeing: the artifact push addresses its one endpoint by path and
    // names nothing, while an
    // attachment push resolves a shortId and registers a file through
    // `$client<QuestController>` / `$client<FolioAttachmentController>`.
    AttachmentUploader,
    // Its other half (#Q4513), for the same reason.
    AttachmentDownloader,
    // These three name nothing private, and are unexported anyway: how a
    // `lore project`, `quest` or `folio` command refuses, renders and reads a
    // reference is the binary's behaviour, not an API.
    LoreRefusals,
    LoreOutput,
    LoreReferences,
    // A project export, started, awaited and saved (#E198).
    ProjectExporter,
    // Stack bundles and the shared stack lookups (#E80).
    LoreStackBundler,
    LoreStackService,
    LoreGitCredentials,
    LoreCodeImport,
    ProjectCommand,
    QuestCommand,
    EpicCommand,
    AreaCommand,
    ChatCommand,
    // A project's bots (#E170).
    BotCommand,
    CiCommand,
    PersonaCommand,
    UseCaseCommand,
    RequirementCommand,
    FolioCommand,
    ExportCommand,
    DirectoryCommand,
    FeedbackCommand,
    ErrorCommand,
    EventCommand,
    SubscriptionCommand,
    // Channels, thresholds, the inbox and preferences (#Q3914).
    ChannelCommand,
    ThresholdCommand,
    // Agents sessions' wakes (#Q5803).
    SessionCommand,
    InboxCommand,
    // A project's dashboards and their cards (#Q4206).
    DashboardCommand,
    QualityCommand,
    // What `alepha verify --report` measured (#Q6817).
    BuildCommand,
    AppInstanceCommand,
    DeployCommand,
    AppsCommand,
    ArtifactCommand,
    AttachmentCommand,
    ReleaseCommand,
    SecretsCommand,
    SigilCommand,
    MachineCommand,
    MonitorCommand,
    // A project's host jobs (#Q3984).
    JobCommand,
    // A project's accounts: Cloudflare, Claude, Copilot (#Q4961).
    AccountCommand,
    // The Agent hosts (#Q4225), and the prompts run on them (#Q4282).
    AgentCommand,
    PromptCommand,
    // The commit push that records a quest's commits (#Q4234).
    CommitsCommand,
    // Lore-hosted git repositories, clone, import and git credential helper (#Q5377).
    CodeCommand,
    // Native Lore pull requests (#Q5444).
    // The GitHub App and a project's repository (epic #E177).
    GitHubCommand,
    // A project's repository on any forge, through a code account (#Q4972).
    RepoCommand,
    WorkflowCommand,
    RegistryCommand,
    StackCommand,
    LoginCommand,
    RootCommand,
  ],
});

// ---------------------------------------------------------------------------

/**
 * An `alepha infra` environment that deploys through Lore.
 *
 * ```ts
 * import { infra } from "alepha/cli/infra";
 * import { lore } from "@alepha/lore/cli";
 *
 * infra({
 *   name: "docs",
 *   environments: {
 *     production: lore({ project: "alepha" }),
 *   },
 * });
 * ```
 *
 * `alepha deploy --env production` then builds the runtime the copy's
 * host accepts, pushes it as `latest`, seals the local secrets into the copy
 * and deploys, following the run. The copy is `infra().name` and the
 * environment's key; `LORE_PROJECT` and `LORE_URL` override `project` and
 * `url`, so `lore()` with no arguments is legal in CI.
 *
 * ⚠️ The declared return type is the generic descriptor, so the published
 * `.d.ts` names neither the adapter class nor anything it injects.
 */
export const lore = (
  options: LoreEnvironmentOptions = {},
): EnvironmentDescriptor<LoreEnvironmentOptions> => ({
  adapter: LoreAdapter,
  options,
});

export * from "./AlephaLoreDeploy.ts";
export * from "./schemas/loreEnvironmentOptions.ts";
export * from "./services/GitContextService.ts";
export * from "./services/GitQuestHistory.ts";
export * from "./services/LoreClientService.ts";
export * from "./services/LoreTokenStore.ts";
export * from "./services/QualityReportReader.ts";
