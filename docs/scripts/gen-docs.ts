import { promises as fs } from "node:fs";
import { dirname, join, relative } from "node:path";

import { $inject } from "alepha";
import { ConventionRegistry } from "alepha/cli";
import { $command } from "alepha/command";
import { $logger } from "alepha/logger";

import type { EnvVarInfo, ModuleInfo } from "./interfaces.ts";
import { DocsRoots } from "./roots.ts";

interface PrimitiveDoc {
  name: string;
  summary: string;
  description: string;
  examples: string[];
  importPath: string;
  options: OptionField[];
  kind: "primitive" | "hook";
}

interface OptionField {
  name: string;
  type: string;
  required: boolean;
  description: string;
}

interface ProviderDoc {
  name: string;
  summary: string;
  description: string;
  importPath: string;
}

interface ModuleData {
  description: string | null;
  primitives: PrimitiveDoc[];
  hooks: PrimitiveDoc[];
  providers: ProviderDoc[];
  envVars: EnvVarInfo[];
}

/**
 * Generates per-reference documentation pages (docs/2-reference/)
 * and per-package documentation pages + READMEs (docs/3-packages/).
 */
export class DocsCommand {
  protected log = $logger();

  /**
   * The rules `alepha check` ships. Injected from the command-free
   * `AlephaCliServices`, so this container gains no CLI command.
   */
  protected readonly conventions = $inject(ConventionRegistry);

  /**
   * The two page trees a run deletes and rewrites whole, relative to the
   * repository root.
   */
  public readonly pageTrees = {
    reference: "docs/2-reference",
    packages: "docs/3-packages",
  };

  /**
   * Everything a run writes, relative to the repository root: the two page
   * trees, and the README of every package that is not private.
   *
   * `check:docs` compares exactly these paths with the index, so a new output
   * in the handler below has to be added here as well, or that check never
   * sees it.
   */
  async outputs(rootDir: string): Promise<string[]> {
    const readmes: string[] = [];
    for (const entry of await this.listPackages(join(rootDir, "packages"))) {
      const pkg = await fs
        .readFile(join(entry.path, "package.json"), "utf-8")
        .then((text) => JSON.parse(text))
        .catch(() => null);
      if (pkg && !pkg.private) {
        readmes.push(relative(rootDir, join(entry.path, "README.md")));
      }
    }
    return [...Object.values(this.pageTrees), ...readmes];
  }

  /**
   * The rule reference page, `2-reference/4-conventions.md`: every rule the
   * registry holds, with its default, what it refuses and the fix it prints.
   * A rule added to the registry appears here on the next `yarn gen`, and
   * `check:docs` refuses the commit until the page is staged.
   */
  generateConventionsMarkdown(): string {
    // A `<rule>` placeholder in a fix sentence would open an HTML tag.
    const cell = (text: string) =>
      text.replaceAll("|", "\\|").replaceAll("<", "&lt;");
    const rows = this.conventions
      .list()
      .map(
        (rule) =>
          `| \`${rule.id}\` | on | ${cell(rule.description)} | ${cell(rule.fix)} |`,
      );
    return [
      "# Conventions",
      "",
      "The rules `alepha check` enforces, as this version ships them. `alepha verify` runs the command between lint and typecheck. The [Conventions guide](/docs/guides-testing-conventions) explains why each rule exists, how to exempt a line and how to configure the command.",
      "",
      "| Rule | Default | Refuses | Write instead |",
      "| --- | --- | --- | --- |",
      ...rows,
      "",
      "A line that is a genuine exception carries `// alepha-allow <rule>: <reason>` on the line above it. The reason is mandatory.",
      "",
    ].join("\n");
  }

  /**
   * Every package directory under `packages/`, one level into each `@scope`
   * directory.
   */
  async listPackages(
    packagesDir: string,
  ): Promise<{ name: string; path: string }[]> {
    const packagePaths: { name: string; path: string }[] = [];
    const dirents = await fs.readdir(packagesDir, { withFileTypes: true });
    for (const d of dirents) {
      if (!d.isDirectory()) continue;
      if (d.name.startsWith("@")) {
        const scopeDir = join(packagesDir, d.name);
        const scopeEntries = await fs.readdir(scopeDir, {
          withFileTypes: true,
        });
        for (const sd of scopeEntries) {
          if (sd.isDirectory()) {
            packagePaths.push({
              name: `${d.name}/${sd.name}`,
              path: join(scopeDir, sd.name),
            });
          }
        }
      } else {
        packagePaths.push({
          name: d.name,
          path: join(packagesDir, d.name),
        });
      }
    }
    return packagePaths;
  }

  /**
   * Parse a JSDoc block into description and @example sections.
   */
  parseJsDoc(jsDocBlock: string): { description: string; examples: string[] } {
    const lines = jsDocBlock
      .split("\n")
      .map((line) => line.replace(/^ \* ?/, ""));

    const descLines: string[] = [];
    const examples: string[] = [];
    let inExample = false;
    let currentExample: string[] = [];

    for (const line of lines) {
      if (line.startsWith("@example")) {
        if (inExample && currentExample.length > 0) {
          examples.push(currentExample.join("\n").trim());
          currentExample = [];
        }
        inExample = true;
        const rest = line.replace(/^@example\s*/, "").trim();
        if (rest) currentExample.push(rest);
        continue;
      }

      if (line.startsWith("@")) {
        if (inExample && currentExample.length > 0) {
          examples.push(currentExample.join("\n").trim());
          currentExample = [];
        }
        inExample = false;
        continue;
      }

      if (inExample) currentExample.push(line);
      else descLines.push(line);
    }

    if (inExample && currentExample.length > 0) {
      examples.push(currentExample.join("\n").trim());
    }

    return {
      description: this.stripLinkTags(descLines.join("\n").trim()),
      examples,
    };
  }

  /**
   * Rewrite JSDoc `{@link X}` / `{@link X|label}` inline tags to backticked
   * names. Markdown renders the raw tag as literal text otherwise - the
   * 2026-08 audit found 46 of them leaking into the reference pages.
   */
  stripLinkTags(text: string): string {
    return text.replace(
      /\{@link\s+([^}|\s]+)(?:\s*\|\s*([^}]+))?\}/g,
      (_, target, label) => `\`${(label ?? target).trim()}\``,
    );
  }

  formatPackageName(name: string): string {
    return name
      .split("-")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
  }

  /**
   * Prose for a table cell: a pipe would end the cell, and a bare `<tag>`
   * would be read as HTML.
   *
   * ⚠️ Angle brackets are escaped OUTSIDE code spans only. Inside backticks
   * markdown prints an entity as written, so `<domain>` escaped there reached
   * the reader, and an agent reading the page as text, as `&lt;domain&gt;`.
   */
  escapeTableCell(str: string): string {
    return str
      .split(/(`[^`]*`)/)
      .map((part) =>
        part.startsWith("`")
          ? part
          : part.replace(/</g, "&lt;").replace(/>/g, "&gt;"),
      )
      .join("")
      .replace(/\|/g, "\\|");
  }

  /**
   * A type for a table cell, which the caller wraps in backticks: only the
   * pipe is escaped. `Array<Service>` inside a code span needs nothing, and
   * escaping it printed `Array&lt;Service&gt;`.
   */
  escapeTypeCell(type: string): string {
    return type.replace(/\|/g, "\\|");
  }

  /**
   * A type written over several lines, as one line: the JSDoc of its members
   * and its line comments dropped, whitespace collapsed, and no space left
   * inside the brackets a formatter broke the line at.
   */
  flattenType(source: string): string {
    return source
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/^\s*\/\/.*$/gm, " ")
      .replace(/\s+/g, " ")
      .replace(/ ;/g, ";")
      .replace(/([(<[]) /g, "$1")
      .replace(/ ([)>\]])/g, "$1")
      .replace(/;? }/g, " }")
      .replace(/[;,]\s*$/, "")
      .trim();
  }

  buildImportPathMap(pkgJson: any): Map<string, string> {
    const map = new Map<string, string>();
    const exports = pkgJson.exports;
    if (!exports || typeof exports !== "object") return map;

    for (const [key, value] of Object.entries(exports)) {
      if (key === "./tsconfig" || key === "./package.json") continue;
      const v = value as any;
      const typesPath = typeof v === "string" ? v : v.types || v.import;
      if (!typesPath?.startsWith("./src/")) continue;

      const sourceDir = typesPath
        .replace("./", "")
        .split("/")
        .slice(0, -1)
        .join("/");
      const importPath =
        key === "." ? pkgJson.name : `${pkgJson.name}/${key.replace("./", "")}`;
      map.set(sourceDir, importPath);
    }

    return map;
  }

  resolveImportPath(
    filePath: string,
    srcDir: string,
    importMap: Map<string, string>,
  ): string {
    const parts = relative(srcDir, filePath).split("/");
    for (let i = parts.length - 1; i >= 0; i--) {
      const hit = importMap.get(`src/${parts.slice(0, i).join("/")}`);
      if (hit) return hit;
    }
    return importMap.get("src/core") ?? "alepha";
  }

  findInterfaceBody(content: string, typeName: string): string | null {
    const m = content.match(
      new RegExp(`export (?:interface|type) ${typeName}[\\s\\S]*?\\{`),
    );
    if (!m || m.index === undefined) return null;

    let depth = 1;
    let i = m.index + m[0].length;
    while (i < content.length && depth > 0) {
      if (content[i] === "{") depth++;
      if (content[i] === "}") depth--;
      i++;
    }
    return content.slice(m.index + m[0].length, i - 1);
  }

  parseInterfaceFields(body: string): OptionField[] {
    const fields: OptionField[] = [];
    let jsDocLines: string[] = [];
    let inJsDoc = false;
    // Brace/paren depth - only treat lines as fields when at top level (depth 0).
    let depth = 0;

    const countBalance = (s: string) => {
      let d = 0;
      let inStr: string | null = null;
      for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (inStr) {
          if (c === inStr && s[i - 1] !== "\\") inStr = null;
          continue;
        }
        if (c === '"' || c === "'" || c === "`") inStr = c;
        else if (c === "{" || c === "(" || c === "[") d++;
        else if (c === "}" || c === ")" || c === "]") d--;
      }
      return d;
    };

    // A field whose type runs over several lines: collected here until the
    // brackets it opened are closed, then flattened. It used to be cut at its
    // first line, which printed `Array<{` for `foreignKeys`.
    let open: { field: OptionField; lines: string[] } | undefined;

    for (const line of body.split("\n")) {
      const trimmed = line.trim();

      if (open) {
        open.lines.push(line);
        // Comments are dropped by `flattenType`; counting their brackets
        // here would close, or never close, the type they sit in.
        if (!/^(\/\*\*|\*|\/\/)/.test(trimmed)) depth += countBalance(line);
        if (depth <= 0) {
          depth = 0;
          open.field.type = this.flattenType(open.lines.join("\n"));
          open = undefined;
        }
        continue;
      }

      if (trimmed.startsWith("/**")) {
        inJsDoc = true;
        jsDocLines = [];
        if (trimmed.endsWith("*/")) {
          inJsDoc = false;
          const c = trimmed.slice(3, -2).trim();
          if (c) jsDocLines.push(c);
        }
        continue;
      }

      if (inJsDoc) {
        if (trimmed.endsWith("*/") || trimmed === "*/") {
          inJsDoc = false;
          const c = trimmed
            .replace(/\*\/.*$/, "")
            .replace(/^\* ?/, "")
            .trim();
          if (c) jsDocLines.push(c);
        } else {
          const c = trimmed.replace(/^\* ?/, "");
          if (c && !/^@(example|param|see|default)/.test(c)) jsDocLines.push(c);
        }
        continue;
      }

      // Only interpret a line as a field declaration when we're at top level.
      const wasTopLevel = depth === 0;
      depth += countBalance(line);

      if (!wasTopLevel) continue;

      const fm = trimmed.match(/^(\w+)(\??)\s*:\s*(.+)/);
      if (fm && !trimmed.startsWith("//")) {
        let typeStr = fm[3].replace(/[;,]\s*$/, "").trim();
        if (typeStr.startsWith("{") || typeStr.startsWith("("))
          typeStr = "Object";

        const field: OptionField = {
          name: fm[1],
          type: typeStr,
          required: fm[2] !== "?",
          description: this.stripLinkTags(
            jsDocLines
              .filter((l) => !l.startsWith("@"))
              .join(" ")
              .split(". ")[0]
              .trim(),
          ),
        };
        fields.push(field);
        // Still inside the brackets this line opened: the type goes on.
        if (depth > 0 && typeStr !== "Object") {
          open = { field, lines: [fm[3]] };
        }
        jsDocLines = [];
      }
    }
    return fields;
  }

  extractOptions(content: string, primitiveName: string): OptionField[] {
    const escaped = primitiveName.replace("$", "\\$");
    const m = content.match(
      new RegExp(
        `export (?:const|function) ${escaped}[\\s\\S]*?\\([\\s\\S]*?options\\??:\\s*(\\w+)`,
      ),
    );
    if (!m) return [];

    // `options: O & { schema: T }` names a type PARAMETER, not an interface,
    // so the table has to follow it to its constraint. Without this,
    // `$notification`'s options table silently vanished the day the
    // primitive grew a second type parameter: nothing errors, the section is
    // simply absent from the generated page.
    const named = this.findInterfaceBody(content, m[1]);
    if (named) return this.parseInterfaceFields(named);

    const constraint = this.constraintOf(content, primitiveName, m[1]);
    const bound = constraint
      ? this.findInterfaceBody(content, constraint)
      : null;
    return bound ? this.parseInterfaceFields(bound) : [];
  }

  /**
   * The upper bound of one of a primitive factory's type parameters.
   *
   * Only the bare name is read: `O extends NotificationPrimitiveOptions<T>`
   * resolves to `NotificationPrimitiveOptions`, which is what
   * {@link findInterfaceBody} looks for anyway, since it matches an
   * interface by name and ignores its generics.
   */
  constraintOf(
    content: string,
    primitiveName: string,
    parameter: string,
  ): string | null {
    const escaped = primitiveName.replace("$", "\\$");
    const declaration = content.match(
      new RegExp(
        `export (?:const|function) ${escaped}[^<(]*<([\\s\\S]*?)>\\s*\\(`,
      ),
    );
    if (!declaration) return null;
    const bound = declaration[1].match(
      new RegExp(`\\b${parameter}\\s+extends\\s+(\\w+)`),
    );
    return bound ? bound[1] : null;
  }

  async extractPrimitiveDoc(
    filePath: string,
    srcDir: string,
    importMap: Map<string, string>,
    isHook: boolean,
  ): Promise<PrimitiveDoc | null> {
    try {
      const content = await fs.readFile(filePath, "utf-8");
      const pattern = isHook
        ? /\/\*\*\s*\n((?:(?!\/\*\*)[\s\S])*?)\s*\*\/\s*\nexport (?:const|function) (use\w+)/
        : /\/\*\*\s*\n((?:(?!\/\*\*)[\s\S])*?)\s*\*\/\s*\nexport (?:const|function) (\$\w+)/;

      const match = content.match(pattern);
      if (!match || match[1].includes("@internal")) return null;

      const { description, examples } = this.parseJsDoc(match[1]);
      return {
        name: match[2],
        summary:
          description
            .split("\n")
            .find((l) => l.trim())
            ?.trim() ?? "",
        description,
        examples,
        importPath: this.resolveImportPath(filePath, srcDir, importMap),
        options: isHook ? [] : this.extractOptions(content, match[2]),
        kind: isHook ? "hook" : "primitive",
      };
    } catch (error) {
      this.log.error(`Error extracting from ${filePath}:`, error);
      return null;
    }
  }

  async extractProviderInfo(
    filePath: string,
    srcDir: string,
    importMap: Map<string, string>,
  ): Promise<ProviderDoc | null> {
    try {
      const content = await fs.readFile(filePath, "utf-8");
      const regex =
        /\/\*\*\s*\n((?:(?!\/\*\*)[\s\S])*?)\s*\*\/\s+export (?:abstract )?class (\w+)/g;
      const fileName =
        filePath
          .split("/")
          .pop()
          ?.replace(/\.tsx?$/, "") ?? "";

      const providers: ProviderDoc[] = [];
      for (const m of content.matchAll(regex)) {
        if (m[1].includes("@internal")) continue;
        const { description } = this.parseJsDoc(m[1]);
        providers.push({
          name: m[2],
          summary:
            description
              .split("\n")
              .find((l) => l.trim())
              ?.trim() ?? "",
          description,
          importPath: this.resolveImportPath(filePath, srcDir, importMap),
        });
      }

      if (providers.length === 0) return null;
      return providers.find((p) => p.name === fileName) ?? providers[0];
    } catch (error) {
      this.log.error(`Error parsing provider file ${filePath}:`, error);
      return null;
    }
  }

  async extractEnvInfo(filePath: string): Promise<EnvVarInfo[]> {
    try {
      const content = await fs.readFile(filePath, "utf-8");
      if (!content.includes("$env(")) return [];

      let schemaMatch = content.match(
        /(?:const|static\s+readonly)\s+envSchema\s*=\s*z\.object\(\{([\s\S]*?)\}\);/,
      );
      if (!schemaMatch) {
        const envCall = content.match(/\$env\(\s*(\w+)\s*\)/);
        const schemaIdent = envCall?.[1];
        if (schemaIdent) {
          const importRe = new RegExp(
            `import\\s*\\{[^}]*\\b${schemaIdent}\\b[^}]*\\}\\s*from\\s*["'](\\.[^"']+)["']`,
          );
          const importMatch = content.match(importRe);
          if (importMatch) {
            const targetPath = join(dirname(filePath), importMatch[1]);
            const importedContent = await fs
              .readFile(targetPath, "utf-8")
              .catch(() => null);
            if (importedContent) {
              const exportedRe = new RegExp(
                `export\\s+const\\s+${schemaIdent}\\s*=\\s*z\\.object\\(\\{([\\s\\S]*?)\\}\\);`,
              );
              schemaMatch = importedContent.match(exportedRe);
            }
          }
        }
      }
      if (!schemaMatch) return [];

      const schema = schemaMatch[1];
      const envVars: EnvVarInfo[] = [];

      for (const name of Array.from(schema.matchAll(/([A-Z][A-Z0-9_]+):/g)).map(
        (m) => m[1],
      )) {
        const start = schema.indexOf(`${name}:`);
        if (start === -1) continue;
        const next = schema
          .slice(start + name.length)
          .match(/[A-Z][A-Z0-9_]+:/);
        const field = schema.slice(
          start,
          next ? start + name.length + (next.index ?? 0) : undefined,
        );

        // zod-idiomatic syntax: optional is a `.optional()` suffix, the type is
        // `: z.<type>(...)`, and description/default are chained methods.
        const isOptional = field.includes(".optional(");
        // `z\s*\.` rather than `z\.`: the formatter breaks a long chain after the `z`,
        // and anchoring on the dot made this whole table vanish whenever a
        // field grew past the print width. Silently - a missing env-var table
        // reads exactly like a module that declares none.
        const typeMatch = field.match(/:\s*z\s*\.\s*(\w+)/);
        if (!typeMatch) continue;

        const descMatch =
          field.match(/\.describe\(\s*"([^"]+)"/) ??
          field.match(/\.describe\(\s*'([^']+)'/) ??
          field.match(/description:\s*"([^"]+)"/) ??
          field.match(/description:\s*'([^']+)'/);
        const defaultMatch =
          field.match(/\.default\(\s*([^)]+)\)/) ??
          field.match(/default:\s*([^,\n}]+)/);
        let defaultValue = defaultMatch?.[1]?.trim();
        if (defaultValue)
          defaultValue = defaultValue.replace(/^["']|["']$/g, "");

        envVars.push({
          name,
          type: typeMatch[1],
          description: descMatch?.[1],
          default: defaultValue,
          optional: isOptional || defaultValue !== undefined,
        });
      }
      return envVars;
    } catch (error) {
      this.log.error(`Error extracting env info from ${filePath}:`, error);
      return [];
    }
  }

  async extractModuleDescription(filePath: string): Promise<string | null> {
    try {
      const content = await fs.readFile(filePath, "utf-8");
      for (const m of content.matchAll(/\/\*\*\s*\n([\s\S]*?)\s*\*\//g)) {
        if (m[1].includes("@module")) return this.parseJsDoc(m[1]).description;
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Read .ts files from a subdirectory, filter, and extract with a callback.
   */
  async readDir<T>(
    dir: string,
    filter: (name: string) => boolean,
    extract: (path: string) => Promise<T | null>,
  ): Promise<T[]> {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      const results = await Promise.all(
        entries
          // .tsx included so hooks rendering JSX (useRoom) still get a page
          .filter((e) => e.isFile() && /\.tsx?$/.test(e.name) && filter(e.name))
          .map((e) => extract(join(dir, e.name))),
      );
      return results.filter((r) => r !== null);
    } catch {
      return [];
    }
  }

  async getEnvInfo(packagePath: string): Promise<EnvVarInfo[]> {
    const seen = new Set<string>();
    const all: EnvVarInfo[] = [];

    const walk = async (dir: string) => {
      try {
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name);
          if (entry.isDirectory() && !entry.name.startsWith("__"))
            await walk(full);
          else if (
            entry.isFile() &&
            entry.name.endsWith(".ts") &&
            !entry.name.endsWith(".spec.ts")
          ) {
            for (const e of await this.extractEnvInfo(full)) {
              if (!seen.has(e.name)) {
                seen.add(e.name);
                all.push(e);
              }
            }
          }
        }
      } catch {
        /* ignore */
      }
    };

    await walk(packagePath);
    return all.sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Collect all data for a module in one pass.
   */
  async collectModuleData(
    sourcePath: string,
    srcDir: string,
    importMap: Map<string, string>,
  ): Promise<ModuleData> {
    const notSpec = (n: string) =>
      !/\.(spec|browser)\.tsx?$/.test(n) && !n.endsWith(".browser.ts");
    // A flat module (`@alepha/ui`'s: `src/core/useIsMobile.ts`, no `hooks/`)
    // keeps its hooks and primitives beside its `index.ts`. Only the files
    // that barrel re-exports are public, so only those get a page: a private
    // `useJobStatusLabels` beside `AdminRouter` is layout, not API.
    const barrel = await fs
      .readFile(join(sourcePath, "index.ts"), "utf-8")
      .catch(() => "");
    const exportedHere = (n: string) =>
      notSpec(n) && barrel.includes(`"./${n.replace(/\.tsx?$/, "")}.ts`);
    const [
      description,
      primitives,
      hooks,
      providers,
      channels,
      envVars,
      flatPrimitives,
      flatHooks,
    ] = await Promise.all([
      // Try index.ts then Alepha.ts for @module description
      this.extractModuleDescription(join(sourcePath, "index.ts")).then(
        (r) =>
          r ?? this.extractModuleDescription(join(sourcePath, "Alepha.ts")),
      ),
      this.readDir(
        join(sourcePath, "primitives"),
        (n) => n.startsWith("$") && notSpec(n),
        (p) => this.extractPrimitiveDoc(p, srcDir, importMap, false),
      ),
      this.readDir(
        join(sourcePath, "hooks"),
        (n) => n.startsWith("use") && notSpec(n),
        (p) => this.extractPrimitiveDoc(p, srcDir, importMap, true),
      ),
      this.readDir(
        join(sourcePath, "providers"),
        (n) => notSpec(n),
        (p) => this.extractProviderInfo(p, srcDir, importMap),
      ),
      // `channels/` holds the same kind of thing as `providers/`: an
      // abstract class an application or a plugin implements. Without it
      // `NotificationChannel` - the whole extension point of the
      // notifications module - had no reference page at all, and an
      // extension point nobody can find is not one.
      this.readDir(
        join(sourcePath, "channels"),
        (n) => notSpec(n),
        (p) => this.extractProviderInfo(p, srcDir, importMap),
      ),
      this.getEnvInfo(sourcePath),
      this.readDir(
        sourcePath,
        (n) => n.startsWith("$") && exportedHere(n),
        (p) => this.extractPrimitiveDoc(p, srcDir, importMap, false),
      ),
      this.readDir(
        sourcePath,
        (n) => /^use[A-Z]/.test(n) && exportedHere(n),
        (p) => this.extractPrimitiveDoc(p, srcDir, importMap, true),
      ),
    ]);

    return {
      description,
      primitives: [...primitives, ...flatPrimitives],
      hooks: [...hooks, ...flatHooks],
      providers: [...providers, ...channels],
      envVars,
    };
  }

  extractModules(pkgJson: any, packagePath: string): ModuleInfo[] | null {
    const exports = pkgJson.exports;
    if (!exports || typeof exports !== "object") return null;

    const modules: ModuleInfo[] = [];
    for (const [key, value] of Object.entries(exports)) {
      if (key === "./tsconfig" || key === "./package.json") continue;
      const v = value as any;
      const typesPath = typeof v === "string" ? v : v.types || v.import;
      if (
        !typesPath?.startsWith("./src/") ||
        (!typesPath.endsWith(".ts") && !typesPath.endsWith(".tsx"))
      )
        continue;

      modules.push({
        name:
          key === "." ? "core" : key.replace(/^\.\//, "").replace(/\//g, "-"),
        exportKey: key,
        sourcePath: join(
          packagePath,
          typesPath.split("/").slice(0, -1).join("/"),
        ),
      });
    }

    return modules.length > 1 ? modules : null;
  }

  getPackageDirName(pkgName: string, allPackages: string[]): string {
    const safeName = pkgName.replace(/\//g, "-");
    const order: Record<string, number> = {
      alepha: 1,
      "@alepha/ui": 2,
    };
    if (order[pkgName]) return `${order[pkgName]}-${safeName}`;
    const reservedCount = Object.keys(order).length;
    const others = allPackages.filter((p) => !order[p]).sort();
    return `${others.indexOf(pkgName) + reservedCount + 1}-${safeName}`;
  }

  getAlephaModuleFilePath(
    moduleName: string,
    subdirPrefixes: Set<string>,
  ): { subdir: string | null; filename: string } {
    if (moduleName === "core") return { subdir: null, filename: "core.md" };
    const idx = moduleName.indexOf("-");
    const prefix = idx === -1 ? moduleName : moduleName.substring(0, idx);
    if (!subdirPrefixes.has(prefix))
      return { subdir: null, filename: `${moduleName}.md` };
    if (idx === -1) return { subdir: prefix, filename: "core.md" };
    return { subdir: prefix, filename: `${moduleName.substring(idx + 1)}.md` };
  }

  generateReferenceMarkdown(doc: {
    name: string;
    description: string;
    importPath: string;
    options?: OptionField[];
    examples?: string[];
  }): string {
    let md = `# ${doc.name}\n\n`;
    md += `## Import\n\n\`\`\`typescript\nimport { ${doc.name} } from "${doc.importPath}";\n\`\`\`\n\n`;
    if (doc.description) md += `## Overview\n\n${doc.description}\n\n`;

    if (doc.options && doc.options.length > 0) {
      md += `## Options\n\n| Option | Type | Required | Description |\n|--------|------|----------|-------------|\n`;
      for (const o of doc.options) {
        md += `| \`${o.name}\` | \`${this.escapeTypeCell(o.type)}\` | ${o.required ? "Yes" : "No"} | ${this.escapeTableCell(o.description)} |\n`;
      }
      md += `\n`;
    }

    if (doc.examples && doc.examples.length > 0) {
      md += `## Examples\n\n`;
      for (const ex of doc.examples) md += `${ex}\n\n`;
    }
    return md;
  }

  /**
   * Generate the API Reference section (primitives, hooks, providers, env vars).
   */
  generateApiReference(
    data: ModuleData,
    urls: { primitives: string; hooks: string; providers: string },
    envLabel: string,
  ): string {
    const hasContent =
      data.primitives.length +
        data.hooks.length +
        data.providers.length +
        data.envVars.length >
      0;
    if (!hasContent) return "";

    let out = `## API Reference\n`;

    if (data.primitives.length > 0) {
      out += `\n### Primitives\n\n`;
      for (const p of data.primitives) {
        out += `- [\`${p.name}\`](${urls.primitives}${p.name.toLowerCase()}) - ${p.summary}\n`;
      }
    }

    if (data.hooks.length > 0) {
      out += `\n### React Hooks\n\n`;
      for (const h of data.hooks) {
        out += `- [\`${h.name}\`](${urls.hooks}${h.name.toLowerCase()}) - ${h.summary}\n`;
      }
    }

    if (data.providers.length > 0) {
      out += `\n### Providers\n\n`;
      for (const p of data.providers) {
        out += `- [\`${p.name}\`](${urls.providers}${p.name.toLowerCase()}) - ${p.summary}\n`;
      }
    }

    if (data.envVars.length > 0) {
      out += `\n### Environment Variables\n\n${envLabel}\n`;
      out += `\n| Variable | Type | Default | Description |\n|----------|------|---------|-------------|\n`;
      for (const e of data.envVars) {
        const req = e.optional ? "" : "**Required**";
        out += `| \`${e.name}\` | ${e.type} | ${e.default ?? (e.optional ? "-" : req)} | ${e.description ?? ""} |\n`;
      }
    }

    return out;
  }

  generateModuleMarkdown(
    pkgJson: any,
    moduleName: string,
    packageName: string,
    data: ModuleData,
  ): string {
    const formatted = this.formatPackageName(moduleName);
    const prefix =
      packageName === "alepha"
        ? "Alepha"
        : `@alepha/${packageName.replace("@alepha/", "")}`;
    // A single-module package passes its own name as the module name - don't
    // render "# @alepha/mqtt - @alepha/mqtt".
    const title =
      moduleName === packageName || formatted === prefix
        ? prefix
        : `${prefix} - ${formatted}`;
    let md = `# ${title}\n\n`;

    if (pkgJson.description && (moduleName === "core" || title === prefix))
      md += `${pkgJson.description}\n\n`;

    md += `## Installation\n\n`;
    if (packageName === "alepha") {
      const idx = moduleName.indexOf("-");
      const importPath =
        moduleName === "core"
          ? "alepha"
          : idx === -1
            ? `alepha/${moduleName}`
            : `alepha/${moduleName.substring(0, idx)}/${moduleName.substring(idx + 1)}`;
      md += `Part of the \`alepha\` package. Import from \`${importPath}\`.\n\n\`\`\`bash\nnpm install alepha\n\`\`\`\n\n`;
    } else if (this.isToolPackage(pkgJson)) {
      md += `\`\`\`bash\nnpx ${pkgJson.name}\n\`\`\`\n\n`;
    } else {
      md += `\`\`\`bash\nnpm install ${pkgJson.name}\n\`\`\`\n\n`;
    }

    if (data.description) md += `## Overview\n\n${data.description}\n\n`;
    md += this.generateApiReference(
      data,
      {
        primitives: "/docs/reference-primitives-",
        hooks: "/docs/reference-react-hooks-",
        providers: "/docs/reference-providers-",
      },
      "Environment variables used to configure this module. These can be set in your `.env` file or through your deployment configuration.",
    );
    return md;
  }

  /**
   * A package's hand-written overview, from the `DOC.md` at its root.
   *
   * {@link collectModuleData} documents what a module exports; it cannot say
   * how the modules fit together or how to start. `DOC.md` does: it becomes
   * the package's overview page on the docs site (beside its module pages, or
   * the whole page when no module carries an `@module` block), the
   * `## Overview` of the generated README, and - through both - an entry in
   * `llms.txt`.
   */
  async readPackageDoc(packagePath: string): Promise<string | null> {
    try {
      const content = await fs.readFile(join(packagePath, "DOC.md"), "utf-8");
      return content.trim() || null;
    } catch {
      return null;
    }
  }

  /**
   * Docs-site page for a package documented by `DOC.md` rather than `@module`.
   */
  generatePackagePage(pkgJson: any, packageName: string, doc: string): string {
    const isCreatePackage = pkgJson.name.startsWith("create-");
    let md = `# ${isCreatePackage ? pkgJson.name : this.formatPackageName(packageName)}\n\n`;
    if (pkgJson.description) md += `${pkgJson.description}\n\n`;
    md += isCreatePackage
      ? `## Usage\n\n\`\`\`bash\nnpm create alepha my-app\n\`\`\`\n\n`
      : this.isToolPackage(pkgJson)
        ? `## Usage\n\n\`\`\`bash\nnpx ${pkgJson.name}\n\`\`\`\n\n`
        : `## Installation\n\n\`\`\`bash\nnpm install ${pkgJson.name}\n\`\`\`\n\n`;
    return `${md}${doc}\n`;
  }

  /**
   * A package that is run with `npx`, never installed into an app: one with
   * a `bin`, none today. `create-alepha` has its own wording, and
   * `alepha` ships a CLI beside the library every app imports.
   */
  isToolPackage(pkgJson: any): boolean {
    return (
      !!pkgJson.bin &&
      pkgJson.name !== "alepha" &&
      !pkgJson.name.startsWith("create-")
    );
  }

  generatePackageReadme(
    pkgJson: any,
    packageName: string,
    data: ModuleData,
    doc: string | null = null,
  ): string {
    // "create-alepha" already contains the brand and is never `npm install`ed
    // - it is run through `npm create`.
    const isCreatePackage = pkgJson.name.startsWith("create-");
    const title = isCreatePackage
      ? pkgJson.name
      : `Alepha ${this.formatPackageName(packageName)}`;
    let md = `# ${title}\n\n`;
    if (pkgJson.description) md += `${pkgJson.description}\n\n`;
    md += isCreatePackage
      ? `## Usage\n\nPart of the Alepha framework, published on its own:\n\n\`\`\`bash\nnpm create alepha my-app\n\`\`\`\n\n`
      : this.isToolPackage(pkgJson)
        ? `## Usage\n\nPart of the Alepha framework, run rather than installed:\n\n\`\`\`bash\nnpx ${pkgJson.name}\n\`\`\`\n\n`
        : `## Installation\n\nPart of the Alepha framework, published on its own:\n\n\`\`\`bash\nnpm install ${pkgJson.name}\n\`\`\`\n\n`;
    if (doc) md += `${doc}\n\n`;
    if (data.description) md += `## Module\n\n${data.description}\n\n`;
    md += this.generateApiReference(
      data,
      {
        primitives: "https://alepha.dev/docs/reference-primitives-",
        hooks: "https://alepha.dev/docs/reference-react-hooks-",
        providers: "https://alepha.dev/docs/reference-providers-",
      },
      "Environment variables used to configure this package.",
    );
    return md;
  }

  docs = $command({
    name: "gen:docs",
    description: "Generate reference pages and package documentation",
    handler: async ({ run }) => {
      const rootDir = DocsRoots.framework;
      const packagesDir = join(rootDir, "packages");
      const referenceDocsDir = join(rootDir, this.pageTrees.reference);
      const primitivesDocsDir = join(referenceDocsDir, "1-primitives");
      const hooksDocsDir = join(referenceDocsDir, "2-react-hooks");
      const providersDocsDir = join(referenceDocsDir, "3-providers");
      const packagesDocsDir = join(rootDir, this.pageTrees.packages);

      await run("clean", async () => {
        await fs.rm(referenceDocsDir, { recursive: true, force: true });
        await fs.mkdir(primitivesDocsDir, { recursive: true });
        await fs.mkdir(hooksDocsDir, { recursive: true });
        await fs.mkdir(providersDocsDir, { recursive: true });
        await fs.rm(packagesDocsDir, { recursive: true, force: true });
        await fs.mkdir(packagesDocsDir, { recursive: true });
      });

      let packagePaths: { name: string; path: string }[];
      try {
        packagePaths = await this.listPackages(packagesDir);
      } catch (error) {
        this.log.error(`Could not read packages directory at: ${packagesDir}`);
        throw error;
      }

      // First pass: collect package names and alepha module structure
      const alephaModules: string[] = [];
      const allPackageNames: string[] = [];

      for (const entry of packagePaths) {
        try {
          const pkg = JSON.parse(
            await fs.readFile(join(entry.path, "package.json"), "utf-8"),
          );
          if (pkg.private) continue;
          allPackageNames.push(pkg.name);
          if (pkg.name === "alepha") {
            const mods = this.extractModules(pkg, entry.path);
            if (mods) alephaModules.push(...mods.map((m) => m.name));
          }
        } catch {
          /* skip */
        }
      }

      const prefixCounts = new Map<string, number>();
      for (const mod of alephaModules) {
        const p = mod.includes("-") ? mod.substring(0, mod.indexOf("-")) : mod;
        prefixCounts.set(p, (prefixCounts.get(p) || 0) + 1);
      }
      const subdirPrefixes = new Set(
        [...prefixCounts].filter(([, c]) => c > 1).map(([p]) => p),
      );

      // Second pass: collect data and generate
      let allPrimitiveDocs: PrimitiveDoc[] = [];
      let allHookDocs: PrimitiveDoc[] = [];
      let allProviderDocs: ProviderDoc[] = [];
      const stats = {
        primitives: 0,
        hooks: 0,
        providers: 0,
        packages: 0,
        readmes: 0,
      };

      for (const entry of packagePaths) {
        await run(`scan ${entry.name}`, async () => {
          const packagePath = entry.path;
          let pkgJson: any;
          try {
            pkgJson = JSON.parse(
              await fs.readFile(join(packagePath, "package.json"), "utf-8"),
            );
          } catch {
            return;
          }
          const realPkgName: string = pkgJson.name;
          if (pkgJson.private) return;

          const importMap = this.buildImportPathMap(pkgJson);
          const srcDir = join(packagePath, "src");
          const dirName = this.getPackageDirName(realPkgName, allPackageNames);
          const pkgDocsDir = join(packagesDocsDir, dirName);
          const modules = this.extractModules(pkgJson, packagePath);
          const doc = await this.readPackageDoc(packagePath);

          if (modules) {
            await fs.mkdir(pkgDocsDir, { recursive: true });
            let written = 0;
            for (const mod of modules) {
              const data = await this.collectModuleData(
                mod.sourcePath,
                srcDir,
                importMap,
              );
              if (!data.description) {
                // Loud on purpose: a silent skip here is how 9 public modules
                // shipped with no docs page (2026-08 audit). Add an `@module`
                // JSDoc block to the module's index.ts to publish it.
                this.log.warn(
                  `no @module block: ${realPkgName} › ${mod.name} - no docs page generated`,
                );
                continue;
              }

              allPrimitiveDocs.push(...data.primitives);
              allHookDocs.push(...data.hooks);
              allProviderDocs.push(...data.providers);
              const md = this.generateModuleMarkdown(
                pkgJson,
                mod.name,
                realPkgName,
                data,
              );

              const { subdir, filename } =
                realPkgName === "alepha"
                  ? this.getAlephaModuleFilePath(mod.name, subdirPrefixes)
                  : { subdir: null, filename: `${mod.name}.md` };

              const targetDir = subdir ? join(pkgDocsDir, subdir) : pkgDocsDir;
              await fs.mkdir(targetDir, { recursive: true });
              await fs.writeFile(join(targetDir, filename), md, "utf-8");
              written++;
              stats.packages++;
            }

            // Documented modules AND a `DOC.md`: the modules each get a page
            // and the `DOC.md` becomes the package's overview beside them.
            // Without this a package's hand-written overview left the site
            // the moment its first module grew an `@module` block, surviving
            // only in the README (`@alepha/ui` and `@alepha/lore` both).
            // `0-` sorts it first in the package's directory.
            if (written > 0 && doc) {
              await fs.writeFile(
                join(pkgDocsDir, "0-overview.md"),
                this.generatePackagePage(pkgJson, realPkgName, doc),
                "utf-8",
              );
            }

            // No module carried an `@module` block, so the directory would be
            // left empty. Fall back to `DOC.md` as a single flat page.
            if (written === 0) {
              await fs.rm(pkgDocsDir, { recursive: true, force: true });
              if (doc) {
                await fs.writeFile(
                  join(packagesDocsDir, `${dirName}.md`),
                  this.generatePackagePage(pkgJson, realPkgName, doc),
                  "utf-8",
                );
                stats.packages++;
              }
            }
          } else {
            // A single "." export may point below src/ (payments-stripe uses
            // ./src/core/index.ts) - read the @module block where the export
            // actually lives, not at an src/index.ts that may not exist.
            const dotExport = pkgJson.exports?.["."];
            const dotTypes =
              typeof dotExport === "string"
                ? dotExport
                : dotExport?.types || dotExport?.import;
            const moduleDir = dotTypes?.startsWith("./src/")
              ? join(packagePath, dirname(dotTypes.replace("./", "")))
              : srcDir;
            const data = await this.collectModuleData(
              moduleDir,
              srcDir,
              importMap,
            );
            if (!data.description && !doc) {
              this.log.warn(
                `no @module block and no DOC.md: ${realPkgName} - no docs page generated`,
              );
              return;
            }
            allPrimitiveDocs.push(...data.primitives);
            allHookDocs.push(...data.hooks);
            allProviderDocs.push(...data.providers);
            await fs.writeFile(
              join(packagesDocsDir, `${dirName}.md`),
              data.description
                ? this.generateModuleMarkdown(
                    pkgJson,
                    entry.name,
                    realPkgName,
                    data,
                  )
                : this.generatePackagePage(pkgJson, realPkgName, doc as string),
              "utf-8",
            );
            stats.packages++;
          }

          // README
          if (realPkgName === "alepha") {
            await fs.copyFile(
              join(rootDir, "README.md"),
              join(packagePath, "README.md"),
            );
          } else {
            const dotExport = pkgJson.exports?.["."];
            const dotTypes =
              typeof dotExport === "string"
                ? dotExport
                : dotExport?.types || dotExport?.import;
            const readmeModuleDir = dotTypes?.startsWith("./src/")
              ? join(packagePath, dirname(dotTypes.replace("./", "")))
              : srcDir;
            const data = await this.collectModuleData(
              readmeModuleDir,
              srcDir,
              importMap,
            );
            // The README's API Reference links every symbol it lists to
            // `/docs/reference-*-<name>`, so the same data has to reach the
            // reference pass or the README advertises a page nobody generates.
            //
            // It reads a DIFFERENT directory from the docs-page pass above:
            // `readmeModuleDir` follows the package's `.` export, while that
            // one walks the module dirs. For `@alepha/ui` only this one finds
            // `src/hooks`, which is how `useIsMobile` came to be listed in the
            // README and 404 on the site. Pushing here closes that by
            // construction rather than by keeping the two dirs in step.
            //
            // Duplicates are expected whenever the two agree, and are dropped
            // by name before the pages are written.
            allPrimitiveDocs.push(...data.primitives);
            allHookDocs.push(...data.hooks);
            allProviderDocs.push(...data.providers);
            await fs.writeFile(
              join(packagePath, "README.md"),
              this.generatePackageReadme(pkgJson, realPkgName, data, doc),
              "utf-8",
            );
          }
          stats.readmes++;
        });
      }

      await run("generate reference", async () => {
        // Both passes above collect symbols, and they overlap wherever a
        // package's `.` export points at a module dir the other already
        // walked. Deduping on the name here rather than guarding each push
        // keeps that overlap harmless and the counts honest - two entries for
        // one hook wrote the same file twice and reported it as two.
        const byName = <T extends { name: string }>(docs: T[]): T[] => [
          ...new Map(docs.map((doc) => [doc.name, doc])).values(),
        ];
        allPrimitiveDocs = byName(allPrimitiveDocs);
        allHookDocs = byName(allHookDocs);
        allProviderDocs = byName(allProviderDocs);

        allPrimitiveDocs.sort((a, b) => a.name.localeCompare(b.name));
        for (const doc of allPrimitiveDocs) {
          await fs.writeFile(
            join(primitivesDocsDir, `${doc.name}.md`),
            this.generateReferenceMarkdown(doc),
            "utf-8",
          );
        }
        stats.primitives = allPrimitiveDocs.length;

        allHookDocs.sort((a, b) => a.name.localeCompare(b.name));
        for (const doc of allHookDocs) {
          await fs.writeFile(
            join(hooksDocsDir, `${doc.name}.md`),
            this.generateReferenceMarkdown(doc),
            "utf-8",
          );
        }
        stats.hooks = allHookDocs.length;

        allProviderDocs.sort((a, b) => a.name.localeCompare(b.name));
        for (const doc of allProviderDocs) {
          await fs.writeFile(
            join(providersDocsDir, `${doc.name}.md`),
            this.generateReferenceMarkdown(doc),
            "utf-8",
          );
        }
        stats.providers = allProviderDocs.length;

        await fs.writeFile(
          join(referenceDocsDir, "4-conventions.md"),
          this.generateConventionsMarkdown(),
          "utf-8",
        );
      });

      this.log.debug(
        `Done: ${stats.primitives} primitives, ${stats.hooks} hooks, ${stats.providers} providers, ${stats.packages} package docs, ${stats.readmes} READMEs`,
      );
    },
  });
}
