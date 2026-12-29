import { basename } from "node:path";

import { $inject } from "alepha";
import { $command } from "alepha/command";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

import { AlephaCliUtils } from "../services/AlephaCliUtils.ts";
import { OxcConfigService } from "../services/OxcConfigService.ts";

export class LintCommand {
  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly utils = $inject(AlephaCliUtils);
  protected readonly oxcConfig = $inject(OxcConfigService);

  public readonly lint = $command({
    name: "lint",
    description: "Lint and format the codebase using oxlint and oxfmt",
    handler: async ({ run, root }) => {
      const legacy: string[] = [];
      if (await this.fs.exists(this.fs.join(root, ".oxlintrc.json"))) {
        legacy.push(".oxlintrc.json");
      }
      if (await this.fs.exists(this.fs.join(root, ".oxfmtrc.json"))) {
        legacy.push(".oxfmtrc.json");
      }
      if (legacy.length > 0) {
        this.log.warn(
          `Ignoring ${legacy.join(" and ")}: alepha lint uses Alepha's base config merged with lint/fmt in alepha.config.ts. Move any overrides there and delete ${legacy.length === 1 ? "that file" : "those files"}.`,
        );
      }

      // oxlint and oxfmt ship embedded in `alepha`: resolved and run from
      // alepha's own install, so the project never declares them.
      const oxlint = this.utils.resolveBin("oxlint");
      const oxfmt = this.utils.resolveBin("oxfmt");

      // The type-aware rules, on when the merged lint config sets `typeAware`.
      await this.utils.useEmbeddedTsrs(root);

      // Lint first, format second, and the order matters: `oxlint --fix`
      // rewrites code (dropping an unused import, unwrapping a useless spread)
      // with no regard for line width, so the formatter has to run afterwards
      // for the tree to end up in a state the next `lint` agrees with. The
      // other order formats, then edits, then reports clean on a file it has
      // just made unformatted.
      //
      // The failure is held rather than thrown, so that a project with one
      // unfixable lint error still gets formatted. Otherwise `lint` leaves the
      // tree half-done and the error it reports is buried under a diff the
      // user did not ask for.
      //
      // `--ignore-pattern node_modules` is not made redundant by the
      // project's `.gitignore`. The two halves of the toolchain disagree here:
      // oxfmt skips `node_modules` unless asked not to
      // (`--with-node-modules`), while oxlint has no built-in exclusion at all
      // and honours only the ignore files it finds. With no `.gitignore` on
      // disk, `oxlint --fix` walks into the dependencies and *rewrites* them.
      //
      // The config is named relative to `root`, the commands' working
      // directory (#Q5822): both tools anchor `ignorePatterns` to the config
      // file's directory, and given an absolute path through a symlink
      // (macOS's `/var` is `/private/var`) they compare it with the resolved
      // paths of the files they walk, match nothing, and lint and format
      // `dist`.
      let unfixed: unknown;
      try {
        await this.oxcConfig.withLintConfig(root, async (configPath) => {
          await run(
            `node "${oxlint}" -c "./${basename(configPath)}" --disable-nested-config --fix --ignore-pattern node_modules`,
            { root },
          );
        });
      } catch (error) {
        unfixed = error;
      }

      await this.oxcConfig.withFmtConfig(root, async (configPath) => {
        await run(
          `node "${oxfmt}" -c "./${basename(configPath)}" --disable-nested-config`,
          { root },
        );
      });

      if (unfixed) {
        throw unfixed;
      }
    },
  });
}
