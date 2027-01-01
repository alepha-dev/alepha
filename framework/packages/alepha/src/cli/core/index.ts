/**
 * The Alepha CLI core: `init`, `dev`, `build`, `verify`, `check`, `db`, `test`,
 * `e2e`, `preview`, `lint`, `typecheck`, `gen`, `pack`, `compile`, `image`, `clean`
 * and `docs`.
 * Loaded automatically when the
 * `alepha` binary runs; each command is documented in the CLI section of the
 * docs site.
 *
 * @module alepha.cli
 */
import { $module } from "alepha";

import { appEntryOptions } from "./atoms/appEntryOptions.ts";
import { buildOptions } from "./atoms/buildOptions.ts";
import { bunOptions } from "./atoms/bunOptions.ts";
import { checkOptions } from "./atoms/checkOptions.ts";
import { dbOptions } from "./atoms/dbOptions.ts";
import { desktopOptions } from "./atoms/desktopOptions.ts";
import { devOptions } from "./atoms/devOptions.ts";
import { e2eOptions } from "./atoms/e2eOptions.ts";
import { fmtOptions } from "./atoms/fmtOptions.ts";
import { imageOptions } from "./atoms/imageOptions.ts";
import { lintOptions } from "./atoms/lintOptions.ts";
import { metaOptions } from "./atoms/metaOptions.ts";
import { testOptions } from "./atoms/testOptions.ts";
import { verifyOptions } from "./atoms/verifyOptions.ts";
import { viteOptions } from "./atoms/viteOptions.ts";
import { BunAssets } from "./bun/BunAssets.ts";
import { BunBuildClientTask } from "./bun/BunBuildClientTask.ts";
import { BunBuildMcpViewsTask } from "./bun/BunBuildMcpViewsTask.ts";
import { BunBuildServerTask } from "./bun/BunBuildServerTask.ts";
import { BunBuildServiceWorkerScriptsTask } from "./bun/BunBuildServiceWorkerScriptsTask.ts";
import { BunBundler } from "./bun/BunBundler.ts";
import { BunDevServerProvider } from "./bun/BunDevServerProvider.ts";
import { BunParser } from "./bun/BunParser.ts";
import { BunRuntimePlugin } from "./bun/BunRuntimePlugin.ts";
import { BunTailwind } from "./bun/BunTailwind.ts";
import { BunToolchain } from "./bun/BunToolchain.ts";
import { BunViteUtils } from "./bun/BunViteUtils.ts";
import { BuildCommand } from "./commands/build.ts";
import { CheckCommand } from "./commands/check.ts";
import { CleanCommand } from "./commands/clean.ts";
import { CompileCommand } from "./commands/compile.ts";
import { DbCommand } from "./commands/db.ts";
import { DevCommand } from "./commands/dev.ts";
import { DocsCommand } from "./commands/docs.ts";
import { E2eCommand } from "./commands/e2e.ts";
import { GenCommand } from "./commands/gen.ts";
import { ImageCommand } from "./commands/image.ts";
import { InitCommand } from "./commands/init.ts";
import { LintCommand } from "./commands/lint.ts";
import { PackCommand } from "./commands/pack.ts";
import { PreviewCommand } from "./commands/preview.ts";
import { RootCommand } from "./commands/root.ts";
import { StackTraceCommand } from "./commands/stacktrace.ts";
import { TestCommand } from "./commands/test.ts";
import { TypecheckCommand } from "./commands/typecheck.ts";
import { VerifyCommand } from "./commands/verify.ts";
import { DescribeItRule } from "./conventions/DescribeItRule.ts";
import { JobNameRule } from "./conventions/JobNameRule.ts";
import { NoBareErrorRule } from "./conventions/NoBareErrorRule.ts";
import { NoDateNowRule } from "./conventions/NoDateNowRule.ts";
import { NoErrorClassRule } from "./conventions/NoErrorClassRule.ts";
import { NoModuleCodeRule } from "./conventions/NoModuleCodeRule.ts";
import { NoToThrowErrorRule } from "./conventions/NoToThrowErrorRule.ts";
import { NoViMockRule } from "./conventions/NoViMockRule.ts";
import { NoWindowDialogRule } from "./conventions/NoWindowDialogRule.ts";
import { NoZodImportRule } from "./conventions/NoZodImportRule.ts";
import { AlephaCliExtensionProvider } from "./providers/AlephaCliExtensionProvider.ts";
import { AppEntryProvider } from "./providers/AppEntryProvider.ts";
import { ViteBuildProvider } from "./providers/ViteBuildProvider.ts";
import { ViteDevServerProvider } from "./providers/ViteDevServerProvider.ts";
import { AlephaCliUtils } from "./services/AlephaCliUtils.ts";
import { AppMapRenderer } from "./services/AppMapRenderer.ts";
import { ArchiveCompressor } from "./services/ArchiveCompressor.ts";
import { BuildPipeline } from "./services/BuildPipeline.ts";
import { BuildSlices } from "./services/BuildSlices.ts";
import { BuiltServer } from "./services/BuiltServer.ts";
import { BunTestRunner } from "./services/BunTestRunner.ts";
import { ConventionRegistry } from "./services/ConventionRegistry.ts";
import { ConventionRunner } from "./services/ConventionRunner.ts";
import { DbMigrationService } from "./services/DbMigrationService.ts";
import { DesktopAdapterResolver } from "./services/DesktopAdapterResolver.ts";
import { DockerImageBuilder } from "./services/DockerImageBuilder.ts";
import { DocsLibrary } from "./services/DocsLibrary.ts";
import { DrizzleKitRunner } from "./services/DrizzleKitRunner.ts";
import { E2ePorts } from "./services/E2ePorts.ts";
import { E2eRunner } from "./services/E2eRunner.ts";
import { MigrationSafetyChecker } from "./services/MigrationSafetyChecker.ts";
import { OxcConfigService } from "./services/OxcConfigService.ts";
import { PackageManagerUtils } from "./services/PackageManagerUtils.ts";
import { PreviewRunner } from "./services/PreviewRunner.ts";
import { ProjectScaffolder } from "./services/ProjectScaffolder.ts";
import { SharedTools } from "./services/SharedTools.ts";
import { StackTraceResolver } from "./services/StackTraceResolver.ts";
import { TestDefaults } from "./services/TestDefaults.ts";
import { ToolchainResolver } from "./services/ToolchainResolver.ts";
import { VerifyReporter } from "./services/VerifyReporter.ts";
import { ViteUtils } from "./services/ViteUtils.ts";
import { WorkspaceApps } from "./services/WorkspaceApps.ts";
import { WorkspaceCompiler } from "./services/WorkspaceCompiler.ts";
import { WorkspacePacker } from "./services/WorkspacePacker.ts";
import { BuildClientTask } from "./tasks/BuildClientTask.ts";
import { BuildCloudflareTask } from "./tasks/BuildCloudflareTask.ts";
import { BuildCompressTask } from "./tasks/BuildCompressTask.ts";
import { BuildHeadersTask } from "./tasks/BuildHeadersTask.ts";
import { BuildManifestTask } from "./tasks/BuildManifestTask.ts";
import { BuildMcpViewsTask } from "./tasks/BuildMcpViewsTask.ts";
import { BuildPrerenderTask } from "./tasks/BuildPrerenderTask.ts";
import { BuildSbomTask } from "./tasks/BuildSbomTask.ts";
import { BuildServerTask } from "./tasks/BuildServerTask.ts";
import { BuildServiceWorkerScriptsTask } from "./tasks/BuildServiceWorkerScriptsTask.ts";
import { BuildStaticTask } from "./tasks/BuildStaticTask.ts";

// ---------------------------------------------------------------------------------------------------------------------

export * from "./alephaPackageJson.ts";
export * from "./atoms/appEntryOptions.ts";
export * from "./atoms/buildOptions.ts";
export * from "./atoms/checkOptions.ts";
export * from "./atoms/dbOptions.ts";
export * from "./atoms/devOptions.ts";
export * from "./atoms/desktopOptions.ts";
export * from "./atoms/e2eOptions.ts";
export * from "./atoms/fmtOptions.ts";
export * from "./atoms/imageOptions.ts";
export * from "./atoms/lintOptions.ts";
export * from "./atoms/metaOptions.ts";
export * from "./atoms/testOptions.ts";
export * from "./atoms/verifyOptions.ts";
export * from "./atoms/bunOptions.ts";
export * from "./atoms/viteOptions.ts";
export * from "./commands/build.ts";
export * from "./commands/check.ts";
export * from "./commands/clean.ts";
export * from "./commands/compile.ts";
export * from "./commands/image.ts";
export * from "./commands/db.ts";
export * from "./commands/docs.ts";
export * from "./commands/dev.ts";
export * from "./commands/e2e.ts";
export * from "./commands/gen/openapi.ts";
export * from "./commands/init.ts";
export * from "./commands/lint.ts";
export * from "./commands/pack.ts";
export * from "./commands/preview.ts";
export * from "./commands/root.ts";
export * from "./commands/test.ts";
export * from "./commands/typecheck.ts";
export * from "./commands/verify.ts";
export * from "./conventions/ConventionRule.ts";
export * from "./conventions/DescribeItRule.ts";
export * from "./conventions/JobNameRule.ts";
export * from "./conventions/NoBareErrorRule.ts";
export * from "./conventions/NoDateNowRule.ts";
export * from "./conventions/NoErrorClassRule.ts";
export * from "./conventions/NoModuleCodeRule.ts";
export * from "./conventions/NoToThrowErrorRule.ts";
export * from "./conventions/NoViMockRule.ts";
export * from "./conventions/NoWindowDialogRule.ts";
export * from "./conventions/NoZodImportRule.ts";
export * from "./providers/AlephaCliExtensionProvider.ts";
export * from "./providers/AppEntryProvider.ts";
export * from "./providers/ViteBuildProvider.ts";
export * from "./providers/ViteDevServerProvider.ts";
export * from "./schemas/buildManifest.ts";
export * from "./services/BuildManifestReader.ts";
export * from "./schemas/presetSchema.ts";
export * from "./schemas/toolchainSchema.ts";
export * from "./schemas/infraProviderSchema.ts";
export * from "./schemas/verifyReportSchema.ts";
export * from "./services/AlephaCliUtils.ts";
export * from "./services/AppMapRenderer.ts";
export * from "./services/PackageManagerUtils.ts";
export * from "./services/ProjectScaffolder.ts";
export * from "./services/ArchiveCompressor.ts";
export * from "./services/AssetWalker.ts";
export * from "./services/BuildPipeline.ts";
export * from "./services/BuildSlices.ts";
export * from "./services/BuiltServer.ts";
export * from "./services/BunTestRunner.ts";
export * from "./services/ConventionRegistry.ts";
export * from "./services/ConventionRunner.ts";
export * from "./services/DbMigrationService.ts";
export * from "./services/DockerImageBuilder.ts";
export * from "./services/DrizzleKitRunner.ts";
export * from "./services/E2ePorts.ts";
export * from "./services/E2eRunner.ts";
export * from "./services/PreviewRunner.ts";
export * from "./services/WorkspaceApps.ts";
export * from "./services/MigrationSafetyChecker.ts";
export * from "./services/VerifyReporter.ts";
export * from "./services/ViteUtils.ts";
export * from "./services/DesktopAdapterResolver.ts";
export * from "./services/DocsLibrary.ts";
export * from "./services/OxcConfigService.ts";
export * from "./services/SharedTools.ts";
export * from "./services/ToolchainResolver.ts";
export * from "./services/WorkspaceCompiler.ts";
export * from "./services/WorkspacePacker.ts";
export * from "./tasks/BuildClientTask.ts";
export * from "./tasks/BuildCloudflareTask.ts";
export * from "./tasks/BuildCompressTask.ts";
export * from "./tasks/BuildHeadersTask.ts";
export * from "./tasks/BuildManifestTask.ts";
export * from "./tasks/BuildPrerenderTask.ts";
export * from "./tasks/BuildServerTask.ts";
export * from "./tasks/BuildStaticTask.ts";
export * from "./tasks/BuildTask.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Services, providers, and build tasks: no commands.
 * Use this module when you need CLI utilities without registering commands.
 *
 * ⚠️ **The build tasks live here rather than in {@link AlephaCli}, and that is
 * the whole point of the split.** `Alepha.inject` registers the module that
 * DECLARES a service, through the `[MODULE]` back-reference, so a task
 * declared beside the commands would drag every one of them into any
 * container that injected one. `lore apps build` needs
 * {@link BuildCloudflareTask}; declared in `AlephaCli` that would grow the
 * `lore` binary a `build`, a `dev`, a `db` and a `verify` under a second name
 * and a second release cadence. `@alepha/lore`'s `commandSurface.spec.ts`
 * (under `lore/` in this repository) is the guard, and `commandSurface` here
 * is the framework-side half.
 *
 * Neither obvious escape works, which is why the fix is which module declares
 * what: `getTopLevelCommands` subtracts by `children`, so hiding a command
 * that way republishes it one level down, and `hide` is read only by the help
 * renderer, so a hidden command still executes.
 *
 * ⚠️ Command-free is not the same as bundle-safe. This module still holds
 * `ViteBuildProvider`, so importing from it reaches Vite and `node:` builtins.
 * The Worker-safe entry point is `index.workerd.ts`.
 */
export const AlephaCliServices = $module({
  name: "alepha.cli.services",
  // The tasks resolve `buildOptions`, so it belongs to whichever module
  // declares them. Left behind on `AlephaCli` it would read as unregistered
  // from a container that has the tasks and not the commands.
  atoms: [
    buildOptions,
    bunOptions,
    checkOptions,
    dbOptions,
    desktopOptions,
    e2eOptions,
    fmtOptions,
    imageOptions,
    lintOptions,
    testOptions,
    verifyOptions,
    viteOptions,
  ],
  // Toolchain `bun`: the same commands, bundled by Bun. Decided here, before
  // the services below are registered, so nothing ever holds a Vite one.
  register: (alepha) => {
    if (!BunToolchain.isActive()) {
      return;
    }
    alepha.with({ provide: ViteUtils, use: BunViteUtils });
    alepha.with({ provide: ViteDevServerProvider, use: BunDevServerProvider });
    alepha.with({ provide: BuildClientTask, use: BunBuildClientTask });
    alepha.with({ provide: BuildServerTask, use: BunBuildServerTask });
    alepha.with({ provide: BuildMcpViewsTask, use: BunBuildMcpViewsTask });
    alepha.with({
      provide: BuildServiceWorkerScriptsTask,
      use: BunBuildServiceWorkerScriptsTask,
    });
  },
  variants: [
    BunAssets,
    BunBuildClientTask,
    BunBuildMcpViewsTask,
    BunBuildServerTask,
    BunBuildServiceWorkerScriptsTask,
    BunBundler,
    BunDevServerProvider,
    BunParser,
    BunRuntimePlugin,
    BunTailwind,
    BunViteUtils,
  ],
  services: [
    // Services & providers
    BunToolchain,
    AlephaCliUtils,
    PackageManagerUtils,
    ViteUtils,
    SharedTools,
    ToolchainResolver,
    ProjectScaffolder,
    AppEntryProvider,
    ViteDevServerProvider,
    ViteBuildProvider,
    ArchiveCompressor,
    BuildSlices,
    BuiltServer,
    BunTestRunner,
    TestDefaults,
    BuildPipeline,
    DockerImageBuilder,
    DesktopAdapterResolver,
    DocsLibrary,
    DrizzleKitRunner,
    E2ePorts,
    E2eRunner,
    PreviewRunner,
    WorkspaceApps,
    MigrationSafetyChecker,
    DbMigrationService,
    OxcConfigService,
    AppMapRenderer,
    WorkspaceCompiler,
    StackTraceResolver,
    // Convention rules, and what reads them: `alepha check`, the docs
    // generator and the repository script all inject the runner, and none of
    // them wants the commands.
    ConventionRegistry,
    ConventionRunner,
    NoDateNowRule,
    NoBareErrorRule,
    NoErrorClassRule,
    NoZodImportRule,
    NoViMockRule,
    DescribeItRule,
    NoToThrowErrorRule,
    NoModuleCodeRule,
    NoWindowDialogRule,
    JobNameRule,
    WorkspacePacker,
    VerifyReporter,
    // Build tasks. `BuildCommand` orchestrates these and stays in `AlephaCli`:
    // it is a command, and it is the thing nobody outside the CLI wants.
    BuildClientTask,
    BuildCloudflareTask,
    BuildCompressTask,
    BuildHeadersTask,
    BuildManifestTask,
    BuildMcpViewsTask,
    BuildPrerenderTask,
    BuildSbomTask,
    BuildServerTask,
    BuildServiceWorkerScriptsTask,
    BuildStaticTask,
  ],
});

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Full CLI module: all services and commands.
 *
 * It imports {@link AlephaCliServices} explicitly rather than picking it up
 * through whichever service happens to inject one of its members, so `alepha
 * build` keeps every task and the `buildOptions` atom whatever the tasks are
 * refactored into later.
 */
export const AlephaCli = $module({
  name: "alepha.cli",
  imports: [AlephaCliServices],
  atoms: [appEntryOptions, devOptions, metaOptions],
  services: [
    AlephaCliExtensionProvider,
    // Commands
    BuildCommand,
    CheckCommand,
    CleanCommand,
    DbCommand,
    DevCommand,
    DocsCommand,
    E2eCommand,
    InitCommand,
    LintCommand,
    CompileCommand,
    ImageCommand,
    PackCommand,
    PreviewCommand,
    RootCommand,
    StackTraceCommand,
    TestCommand,
    TypecheckCommand,
    VerifyCommand,
    GenCommand,
  ],
});

export * from "./services/ActorHostCollection.ts";
export * from "./services/DurableObjectConfig.ts";
