import { $inject } from "alepha";
import { FileSystemProvider } from "alepha/system";

export interface I18nCheckOptions {
  root: string;
  scan: string[];
  dynamicPrefixes: string[];
  exclude: string[];
}

export interface I18nCheckResult {
  /**
   * Total number of keys discovered across all dictionary files.
   */
  totalKeys: number;
  /**
   * Number of keys exempted via `dynamicPrefixes`.
   */
  exemptKeys: number;
  /**
   * Number of source files scanned for references.
   */
  scannedFiles: number;
  /**
   * Dictionary files that contributed keys.
   */
  dictionaryFiles: string[];
  /**
   * Keys that have no quoted-literal reference anywhere in the scan.
   */
  unused: string[];
  /**
   * Entries written with a `{0}`-style placeholder Alepha never interpolates.
   */
  badPlaceholders: I18nBadPlaceholder[];
  /**
   * `tr(...)` call sites that pass fewer arguments than their key needs.
   */
  missingArgs: I18nMissingArg[];
  /**
   * `tr(...)` call sites that leave a `{name}` of their entry unfilled.
   */
  missingNames: I18nMissingName[];
  /**
   * Plural entries whose categories do not fit their language: an error for
   * a missing category or a key that is plural in one language and a plain
   * string in another, a warning for a category the language never selects.
   */
  pluralIssues: I18nPluralIssue[];
  /**
   * Keys declared more than once for the same language across dictionary
   * files (or within one catalog). `I18nProvider` resolves the first
   * registered catalog silently, so duplicates cause shadowing bugs.
   */
  duplicates: I18nDuplicateKey[];
}

export interface I18nDuplicateKey {
  /**
   * The dotted key declared more than once for the same language.
   */
  key: string;
  /**
   * The language in which the key is duplicated.
   */
  lang: string;
  /**
   * Absolute paths of the dictionary files declaring the key.
   */
  files: string[];
}

export interface I18nPluralIssue {
  /**
   * `error` fails the check; `warning` is printed and does not.
   */
  severity: "error" | "warning";
  /**
   * - `missing`: a category the language selects (or `other`) is absent.
   * - `unexpected`: a category the language never selects is present.
   * - `mixed`: the key is a variant object here and a plain string in
   *   another language's catalog.
   */
  kind: "missing" | "unexpected" | "mixed";
  /**
   * The dotted key of the entry.
   */
  key: string;
  /**
   * The language of the catalog the entry is declared in.
   */
  lang: string;
  /**
   * The categories missing or unexpected; for `mixed`, the languages that
   * write the key as a plain string.
   */
  categories: string[];
  /**
   * Absolute path of the dictionary file the entry is declared in.
   */
  file: string;
}

export interface I18nMissingName {
  /**
   * The dotted key whose `{name}` placeholders go unfilled.
   */
  key: string;
  /**
   * The names the call does not pass, `count` meaning the `count` option.
   */
  names: string[];
  /**
   * Absolute path of the file holding the call.
   */
  file: string;
}

export interface I18nMissingArg {
  /**
   * The dotted key whose placeholders go unfilled.
   */
  key: string;
  /**
   * Highest `$N` the entry uses, i.e. how many arguments it needs.
   */
  needs: number;
  /**
   * How many the call site passes, `0` when it passes no `args` at all.
   */
  got: number;
  /**
   * Absolute path of the file holding the call.
   */
  file: string;
}

export interface I18nBadPlaceholder {
  /**
   * Absolute path of the dictionary file the entry was declared in.
   */
  file: string;
  /**
   * The dotted key the placeholder belongs to.
   */
  key: string;
  /**
   * The offending placeholder as written, e.g. `{0}`.
   */
  placeholder: string;
}

export interface I18nKeyDeclaration {
  /**
   * The dotted key.
   */
  key: string;
  /**
   * Where its `"a.b.c":` starts in the file.
   */
  index: number;
  /**
   * Where its value stops: the next declaration, the end of the
   * `$dictionary` call it sits in, or the end of the file.
   */
  end: number;
}

export class I18nCheckService {
  protected readonly fs = $inject(FileSystemProvider);

  /**
   * File extensions considered when scanning for dictionaries / usage.
   */
  protected readonly scanExts = [".ts", ".tsx", ".mts", ".cts"];

  /**
   * Built-in path substrings that are always excluded from scanning.
   */
  protected readonly defaultExcludes = [
    "/node_modules/",
    "/dist/",
    "/__tests__/",
    "/.alepha/",
    ".spec.ts",
    ".spec.tsx",
    ".test.ts",
    ".test.tsx",
  ];

  /**
   * Matches a quoted dotted property key on the left-hand side of a
   * dictionary entry: `"some.dotted.key":`. The "at least one dot"
   * requirement rules out unrelated quoted strings (e.g. JSON literals
   * inside helper text).
   */
  protected readonly keyDeclarationRe = /"([\w-]+(?:\.[\w-]+)+)"\s*:/g;

  /**
   * Heuristic for spotting files that declare a dictionary. Conservative
   * by design: we'd rather scan a few unrelated files than miss a
   * dictionary tucked away in an unusual location.
   */
  protected readonly dictionaryMarker = "$dictionary";

  /**
   * Captures the module specifier of a lazily-imported dictionary, i.e. the
   * `"./fr.ts"` in `$dictionary({ lazy: () => import("./fr.ts") })`. Apps
   * commonly split each language into its own file so a session only ships the
   * active locale: those key files carry no `$dictionary` marker, so without
   * this the keys would be invisible to the check.
   *
   * `[^{}]*?` keeps the match inside the `$dictionary` call's own object literal
   * (it stops at the first brace), so unrelated lazy imports in the same file,
   * e.g. a sibling `$page({ lazy: () => import("./Page.tsx") })` or a
   * `$dictionary` whose `lazy` returns an inline `({ default: {…} })` object,
   * are never mistaken for dictionary key files.
   */
  protected readonly dictionaryLazyImportRe =
    /\$dictionary\s*\(\s*\{[^{}]*?import\s*\(\s*["']([^"']+)["']/g;

  /**
   * Matches an ICU/`String.format`-style placeholder (`{0}`, `{1}`, …) inside a
   * dictionary file.
   *
   * Alepha interpolates `$1`, `$2`, … and `{name}` (see `I18nProvider.render`),
   * and a name is never a number: `{0}` is not a placeholder, so it survives
   * verbatim into the rendered string and the user
   * reads a literal `{0}` where a number or a name belonged. The failure is
   * entirely silent (no throw, no missing-key fallback), which is why it is worth
   * a check rather than a code review. The two syntaxes are unambiguous, so a
   * match is always a mistake and never a deliberate choice.
   */
  protected readonly badPlaceholderRe = /\{\d+\}/g;

  /**
   * Matches a `{name}` placeholder, or the `{{` / `}}` escape that writes a
   * literal brace (matched so the scan steps over it, never collected).
   * A `${name}` is a template literal's substitution in the file's own code,
   * not a placeholder.
   */
  protected readonly namedPlaceholderRe = /\{\{|\}\}|(?<!\$)\{(\w+)\}/g;

  /**
   * Whether a file is left out of the scan: a built-in or configured
   * exclude found in its path. Both sides are compared with `/` separators,
   * so a Windows path (`C:\\app\\node_modules\\x.ts`) matches `/node_modules/`
   * and an `exclude` written with `/` as well.
   */
  protected isExcluded(abs: string, excludes: string[]): boolean {
    const path = abs.replaceAll("\\", "/");
    return excludes.some((sub) => path.includes(sub.replaceAll("\\", "/")));
  }

  /**
   * The path the excludes are matched against: a file under the project root
   * is read from the root down, so a project that itself lives under a
   * `dist` or a `node_modules` directory is not excluded whole. A file
   * outside the root (a `scan` entry starting with `..`) keeps its full path.
   */
  protected fromRoot(abs: string, root: string): string {
    const base = root.replace(/[\\/]+$/, "");
    const rest = abs.slice(base.length);
    return abs.startsWith(base) && /^[\\/]/.test(rest) ? rest : abs;
  }

  /**
   * Find unused translation keys.
   *
   * Discovery is fully static: we walk `scan` dirs, identify files
   * that contain `$dictionary` (the literal substring) plus any
   * per-language files they lazily `import(...)`, extract every
   * `"a.b.c": ...` property key declared across them, then grep the
   * source files for a quoted-literal occurrence of each key: every file
   * but the lazily imported ones, a file holding `$dictionary` being read
   * without its dictionaries and key declarations.
   * Anything matching a `dynamicPrefixes` entry is exempted.
   */
  public async check(options: I18nCheckOptions): Promise<I18nCheckResult> {
    const { root, scan, dynamicPrefixes, exclude } = options;
    const excludes = [...this.defaultExcludes, ...exclude];

    const allFiles: string[] = [];
    for (const dir of scan) {
      const absDir = this.fs.join(root, dir);
      let entries: string[];
      try {
        entries = await this.fs.ls(absDir, { recursive: true });
      } catch {
        // Missing scan dir is silently skipped: config carries
        // optional paths (e.g. .vendor/**) that may not exist locally.
        continue;
      }
      for (const rel of entries) {
        const abs = this.fs.join(absDir, rel);
        if (!this.scanExts.some((ext) => abs.endsWith(ext))) continue;
        if (this.isExcluded(this.fromRoot(abs, root), excludes)) continue;
        allFiles.push(abs);
      }
    }

    const fileContents = new Map<string, string>();
    for (const file of allFiles) {
      fileContents.set(file, await this.fs.readTextFile(file));
    }

    // A file is a dictionary if it declares `$dictionary` OR it is the target
    // of a `$dictionary({ lazy: () => import("…") })` (the split per-language
    // key files, which carry no marker of their own). Resolving the lazy
    // targets first lets their keys be extracted below and keeps them out of
    // the usage corpus (their `"key": "value"` lines aren't references).
    const dictionarySet = new Set<string>();
    const lazyTargets = new Set<string>();
    for (const [file, text] of fileContents) {
      if (!text.includes(this.dictionaryMarker)) continue;
      dictionarySet.add(file);
      for (const m of text.matchAll(this.dictionaryLazyImportRe)) {
        const target = this.resolveImport(file, m[1], fileContents);
        if (target) {
          dictionarySet.add(target);
          lazyTargets.add(target);
        }
      }
    }

    // The language of each dictionary, where it can be proven: a lazily
    // imported key file takes the language of the `$dictionary` call that
    // imports it, and an inline object the language of the call it sits in.
    const fileLang = new Map<string, string>();
    const inlineLangs = new Map<
      string,
      Array<{ start: number; end: number; lang: string }>
    >();
    for (const [file, raw] of fileContents) {
      if (!raw.includes(this.dictionaryMarker)) continue;
      const calls = this.dictionaryCalls(this.blankComments(raw));
      for (const call of calls) {
        if (!call.lang) continue;
        if (call.importSpec) {
          const target = this.resolveImport(
            file,
            call.importSpec,
            fileContents,
          );
          if (target && !fileLang.has(target)) fileLang.set(target, call.lang);
          continue;
        }
        const ranges = inlineLangs.get(file) ?? [];
        ranges.push({ start: call.start, end: call.end, lang: call.lang });
        inlineLangs.set(file, ranges);
      }
    }
    // key → its value in each catalog: variant names, or `null` for a plain
    // string. Values that are neither (an identifier, a call) are not recorded.
    const entries = new Map<
      string,
      Array<{ lang: string | undefined; file: string; names: string[] | null }>
    >();

    // lang → key → files declaring it (to detect duplicates across split
    // dictionaries or within a single catalog for the same language).
    const langKeyFiles = new Map<string, Map<string, string[]>>();

    const dictionaryFiles: string[] = [];
    const allKeys = new Set<string>();
    const badPlaceholders: I18nBadPlaceholder[] = [];
    // key → highest `$N` its value uses. Only keys that need arguments are
    // recorded, so the call-site scan below stays proportional to those.
    const arity = new Map<string, number>();
    // key → the `{name}` placeholders its value uses, across its variants.
    const names = new Map<string, Set<string>>();
    for (const file of dictionarySet) {
      const raw = fileContents.get(file);
      if (!raw) continue;
      // Both scans below read the text BETWEEN two key declarations, so a
      // comment sitting there is attributed to the entry above it. A comment
      // documenting placeholders (exactly the kind a careful dictionary
      // carries) then makes its neighbour look like it needs arguments it
      // does not, and the entry fails a check its own documentation caused.
      const text = this.blankComments(raw);
      const before = allKeys.size;
      const calls = this.dictionaryCalls(text);
      const declarations: I18nKeyDeclaration[] = [];
      for (const m of text.matchAll(this.keyDeclarationRe)) {
        allKeys.add(m[1]);
        const index = m.index ?? 0;
        // An entry of an inline dictionary stops with its `$dictionary`
        // call: the code after it is not part of the value.
        const call = calls.find((c) => index > c.start && index < c.end);
        declarations.push({ key: m[1], index, end: call?.end ?? text.length });
      }
      for (let i = 0; i < declarations.length - 1; i++) {
        declarations[i].end = Math.min(
          declarations[i].end,
          declarations[i + 1].index,
        );
      }
      badPlaceholders.push(
        ...this.findBadPlaceholders(file, text, declarations),
      );
      this.collectArity(text, declarations, arity);
      this.collectNames(text, declarations, names);
      for (const m of text.matchAll(this.keyDeclarationRe)) {
        const at = m.index ?? 0;
        const value = this.readValue(text, at + m[0].length);
        if (value === undefined) continue;
        const lang =
          fileLang.get(file) ??
          inlineLangs.get(file)?.find((r) => at > r.start && at < r.end)?.lang;
        if (lang) {
          let byKey = langKeyFiles.get(lang);
          if (!byKey) {
            byKey = new Map<string, string[]>();
            langKeyFiles.set(lang, byKey);
          }
          const files = byKey.get(m[1]) ?? [];
          files.push(file);
          byKey.set(m[1], files);
        }
        const list = entries.get(m[1]) ?? [];
        list.push({ lang, file, names: value });
        entries.set(m[1], list);
      }
      if (allKeys.size > before) dictionaryFiles.push(file);
    }

    // Concatenate every source file into one corpus so each key is tested
    // with a single regex run rather than O(files × keys). A lazily imported
    // key file is not a source file. A file declaring a dictionary is one,
    // minus its dictionaries and key declarations, which are not references.
    const corpusParts: string[] = [];
    const sourceFiles: Array<[string, string]> = [];
    let scannedFiles = 0;
    for (const [file, raw] of fileContents) {
      if (lazyTargets.has(file)) continue;
      const text = dictionarySet.has(file) ? this.blankDictionaries(raw) : raw;
      corpusParts.push(text);
      sourceFiles.push([file, text]);
      scannedFiles++;
    }
    const corpus = corpusParts.join("\n");

    const missingArgs: I18nMissingArg[] = [];
    const missingNames: I18nMissingName[] = [];
    for (const [file, text] of sourceFiles) {
      missingArgs.push(...this.findMissingArgs(file, text, arity));
      missingNames.push(...this.findMissingNames(file, text, names));
    }

    const pluralIssues = this.checkPlurals(entries, sourceFiles);

    const duplicates: I18nDuplicateKey[] = [];
    for (const [lang, byKey] of langKeyFiles) {
      for (const [key, files] of byKey) {
        if (files.length > 1) {
          duplicates.push({ key, lang, files: [...files].sort() });
        }
      }
    }
    duplicates.sort(
      (a, b) => a.lang.localeCompare(b.lang) || a.key.localeCompare(b.key),
    );

    let exemptKeys = 0;
    const unused: string[] = [];
    for (const key of allKeys) {
      if (dynamicPrefixes.some((p) => key.startsWith(p))) {
        exemptKeys++;
        continue;
      }
      const literal = key.replace(/[.\\]/g, (c) => `\\${c}`);
      // Key must appear as a quoted string literal: `"..."`, `'...'`,
      // or `` `...` ``. Quotes on both sides rule out accidental
      // substring hits in longer keys.
      const re = new RegExp(`["'\`]${literal}["'\`]`);
      if (!re.test(corpus)) unused.push(key);
    }

    return {
      totalKeys: allKeys.size,
      exemptKeys,
      scannedFiles,
      dictionaryFiles,
      unused: unused.sort(),
      badPlaceholders,
      missingArgs,
      missingNames,
      pluralIssues,
      duplicates,
    };
  }

  /**
   * The CLDR plural categories. An entry whose variant names are all among
   * them is a plural entry, unless a call passes it `select:`.
   */
  protected readonly pluralCategoryNames = new Set([
    "zero",
    "one",
    "two",
    "few",
    "many",
    "other",
  ]);

  /**
   * Validate every plural entry whose language is known against the rules of
   * that language.
   *
   * - **Required**: `other`, plus every category `select(n)` returns for the
   *   integers 0 to 200. Not `resolvedOptions().pluralCategories`: French
   *   resolves `one, many, other` on current ICU, and only 1,000,000 and its
   *   multiples select `many`, so requiring it would report every French
   *   entry written with `one` and `other`.
   * - **Allowed**: `resolvedOptions().pluralCategories`. Anything else is a
   *   warning.
   * - A key that is a variant object in one language and a plain string in
   *   another is an error: a language with no distinction writes `other`
   *   alone, so the call site passes a count in every language.
   *
   * An entry with any variant name outside the CLDR categories is a select,
   * and is left alone: its `other` is the compiler's.
   */
  protected checkPlurals(
    entries: Map<
      string,
      Array<{ lang: string | undefined; file: string; names: string[] | null }>
    >,
    sourceFiles: Array<[string, string]>,
  ): I18nPluralIssue[] {
    const issues: I18nPluralIssue[] = [];
    for (const [key, values] of entries) {
      const variants = values.filter((v) => v.names !== null);
      if (variants.length === 0) continue;
      const plural = variants.every((v) =>
        (v.names ?? []).every((n) => this.pluralCategoryNames.has(n)),
      );
      if (!plural || this.passesSelect(key, sourceFiles)) continue;

      const plainLangs = [
        ...new Set(
          values
            .filter((v) => v.names === null && v.lang)
            .map((v) => v.lang as string),
        ),
      ];

      for (const v of variants) {
        if (!v.lang) continue;
        const rules = this.categoriesOf(v.lang);
        if (!rules) continue;
        const names = new Set(v.names);
        const missing = this.cldrOrder(
          [...rules.required].filter((c) => !names.has(c)),
        );
        if (missing.length > 0) {
          issues.push({
            severity: "error",
            kind: "missing",
            key,
            lang: v.lang,
            categories: missing,
            file: v.file,
          });
        }
        const unexpected = this.cldrOrder(
          [...names].filter((c) => !rules.allowed.has(c)),
        );
        if (unexpected.length > 0) {
          issues.push({
            severity: "warning",
            kind: "unexpected",
            key,
            lang: v.lang,
            categories: unexpected,
            file: v.file,
          });
        }
        const others = plainLangs.filter((lang) => lang !== v.lang);
        if (others.length > 0) {
          issues.push({
            severity: "error",
            kind: "mixed",
            key,
            lang: v.lang,
            categories: others,
            file: v.file,
          });
        }
      }
    }
    return issues;
  }

  /**
   * Sort categories in CLDR order (`zero` to `other`), anything else last.
   */
  protected cldrOrder(categories: string[]): string[] {
    const order = [...this.pluralCategoryNames];
    const rank = (c: string) =>
      order.includes(c) ? order.indexOf(c) : order.length;
    return [...categories].sort((a, b) => rank(a) - rank(b));
  }

  /**
   * The categories a language requires and allows, or `undefined` when `Intl`
   * refuses the tag (nothing can be proven about it). Cached per language.
   */
  protected categoriesOf(
    lang: string,
  ): { required: Set<string>; allowed: Set<string> } | undefined {
    if (!this.categoriesCache.has(lang)) {
      let result: { required: Set<string>; allowed: Set<string> } | undefined;
      try {
        const rules = new Intl.PluralRules(lang);
        const required = new Set<string>(["other"]);
        for (let n = 0; n <= 200; n++) required.add(rules.select(n));
        result = {
          required,
          allowed: new Set(rules.resolvedOptions().pluralCategories),
        };
      } catch {
        result = undefined;
      }
      this.categoriesCache.set(lang, result);
    }
    return this.categoriesCache.get(lang);
  }

  protected readonly categoriesCache = new Map<
    string,
    { required: Set<string>; allowed: Set<string> } | undefined
  >();

  /**
   * Whether a call the check can read passes `select:` for `key`, which makes
   * an entry with only CLDR names a select rather than a plural.
   */
  protected passesSelect(
    key: string,
    sourceFiles: Array<[string, string]>,
  ): boolean {
    const literal = key.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);
    const call = new RegExp(
      `\\b(?:tr|translate)\\s*\\(\\s*["'\`]${literal}["'\`]`,
      "g",
    );
    for (const [, text] of sourceFiles) {
      for (const m of text.matchAll(call)) {
        const tail = this.callTail(text, (m.index ?? 0) + m[0].length);
        if (tail && /(^|[{,\s])select\s*[:,}]/.test(tail)) return true;
      }
    }
    return false;
  }

  /**
   * Every `$dictionary(...)` call in a (comment-blanked) file: its span, its
   * language (the `lang` option, else the property it is assigned to), and
   * the specifier it lazily imports, if any.
   */
  protected dictionaryCalls(text: string): Array<{
    start: number;
    end: number;
    lang: string | undefined;
    importSpec: string | undefined;
  }> {
    const calls: Array<{
      start: number;
      end: number;
      lang: string | undefined;
      importSpec: string | undefined;
    }> = [];
    for (const m of text.matchAll(/\$dictionary\s*\(/g)) {
      const open = (m.index ?? 0) + m[0].length - 1;
      const end = this.matchingClose(text, open);
      if (end === undefined) continue;
      const body = text.slice(open, end);
      const option = /(^|[{,\s])lang\s*:\s*["'`]([^"'`]+)["'`]/.exec(body);
      const property = /(\w+)\s*[=:]\s*$/.exec(
        text.slice(Math.max(0, open - 200), m.index ?? 0),
      );
      const importSpec = /^\(\s*\{[^{}]*?import\s*\(\s*["']([^"']+)["']/.exec(
        body,
      )?.[1];
      calls.push({
        start: open,
        end,
        lang: option?.[2] ?? property?.[1],
        importSpec,
      });
    }
    return calls;
  }

  /**
   * A file that declares a dictionary, with every `$dictionary(...)` call and
   * every `"a.b.c":` key declaration replaced by spaces: what is left is the
   * code that may reference a key. Same length, as {@link blankComments}.
   */
  protected blankDictionaries(raw: string): string {
    const out = raw.split("");
    const blank = (from: number, to: number) => {
      for (let i = from; i < to; i++) if (out[i] !== "\n") out[i] = " ";
    };
    const text = this.blankComments(raw);
    for (const call of this.dictionaryCalls(text)) {
      blank(call.start, call.end + 1);
    }
    for (const m of text.matchAll(this.keyDeclarationRe)) {
      blank(m.index ?? 0, (m.index ?? 0) + m[0].length);
    }
    return out.join("");
  }

  /**
   * The index of the bracket closing the one at `open`, skipping strings, or
   * `undefined` when it does not close.
   */
  protected matchingClose(text: string, open: number): number | undefined {
    let depth = 0;
    let quote: string | undefined;
    for (let i = open; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === "\\") i++;
        else if (c === quote) quote = undefined;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") {
        depth--;
        if (depth === 0) return i;
      }
    }
    return undefined;
  }

  /**
   * Read the value of an entry starting at `from` (just after its `:`): the
   * top-level names of a variant object, `null` for a plain string, or
   * `undefined` for anything else (an identifier, a call), which is not read.
   */
  protected readValue(text: string, from: number): string[] | null | undefined {
    let i = from;
    while (i < text.length && /\s/.test(text[i])) i++;
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") return null;
    if (c !== "{") return undefined;
    const end = this.matchingClose(text, i);
    if (end === undefined) return undefined;
    const names = this.propertyNames(text.slice(i + 1, end));
    return names ? [...names] : undefined;
  }

  /**
   * Attribute every `{0}`-style placeholder in a dictionary file to the key it
   * belongs to.
   *
   * The value is matched by position rather than parsed: a formatter is free to
   * wrap a long entry across several lines, so a regex anchored to the key
   * declaration would miss exactly the long strings most likely to interpolate
   * something. The nearest preceding `"a.b.c":` is the owning key.
   */
  protected findBadPlaceholders(
    file: string,
    text: string,
    declarations: I18nKeyDeclaration[],
  ): I18nBadPlaceholder[] {
    const found: I18nBadPlaceholder[] = [];
    for (const m of text.matchAll(this.badPlaceholderRe)) {
      const at = m.index ?? 0;
      let key: string | undefined;
      for (const d of declarations) {
        if (d.index > at) break;
        key = at < d.end ? d.key : undefined;
      }
      if (!key) continue;
      found.push({ file, key, placeholder: m[0] });
    }
    return found;
  }

  /**
   * Replace every comment with spaces, leaving the text the same length.
   *
   * Same length is the whole point: the key declarations are located by index
   * into this string, so deleting the comments outright would slide every
   * declaration after the first one out of position.
   *
   * String literals are tracked rather than skipped naively, because a value
   * may legitimately contain `//`: `"Voir https://example.com/$1"` is a
   * dictionary entry, not a comment, and blanking from the slashes would drop
   * the `$1` and under-count the entry's arity.
   */
  protected blankComments(text: string): string {
    const out = text.split("");
    let quote: string | undefined;
    let comment: "line" | "block" | undefined;

    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      const next = text[i + 1];

      if (comment === "line") {
        if (c === "\n") comment = undefined;
        else out[i] = " ";
        continue;
      }

      if (comment === "block") {
        // Keep newlines so line numbers reported elsewhere stay honest.
        if (c !== "\n") out[i] = " ";
        if (c === "*" && next === "/") {
          out[i + 1] = " ";
          i++;
          comment = undefined;
        }
        continue;
      }

      if (quote) {
        // `\"` inside a string is data, not the closing quote.
        if (c === "\\") i++;
        else if (c === quote) quote = undefined;
        continue;
      }

      if (c === '"' || c === "'" || c === "`") {
        quote = c;
        continue;
      }

      if (c === "/" && next === "/") {
        comment = "line";
        out[i] = " ";
        continue;
      }

      if (c === "/" && next === "*") {
        comment = "block";
        out[i] = " ";
      }
    }

    return out.join("");
  }

  /**
   * Record how many arguments each entry needs: the highest `$N` in its value.
   *
   * Same positional attribution as {@link findBadPlaceholders}: a value's text
   * is whatever lies between its own key declaration and the next one, which
   * survives a formatter wrapping a long entry onto its own line.
   *
   * Entries needing nothing are not recorded at all, so the call-site scan
   * below only ever considers keys that can actually go unfilled.
   */
  protected collectArity(
    text: string,
    declarations: I18nKeyDeclaration[],
    into: Map<string, number>,
  ): void {
    for (let i = 0; i < declarations.length; i++) {
      const start = declarations[i].index;
      const end = declarations[i].end;
      let max = 0;
      for (const m of text.slice(start, end).matchAll(/\$(\d+)/g)) {
        max = Math.max(max, Number.parseInt(m[1], 10));
      }
      if (max > 0) {
        const key = declarations[i].key;
        into.set(key, Math.max(into.get(key) ?? 0, max));
      }
    }
  }

  /**
   * Record the `{name}` placeholders of each entry, across every variant of a
   * variant object (the same positional attribution as {@link collectArity}).
   * `{count}` is recorded too: the `count` option fills it. A numeric `{0}` is
   * the bad placeholder's, and an escaped `{{name}}` is text.
   */
  protected collectNames(
    text: string,
    declarations: I18nKeyDeclaration[],
    into: Map<string, Set<string>>,
  ): void {
    for (let i = 0; i < declarations.length; i++) {
      const start = declarations[i].index;
      const end = declarations[i].end;
      for (const m of text
        .slice(start, end)
        .matchAll(this.namedPlaceholderRe)) {
        const name = m[1];
        if (!name || /^\d+$/.test(name)) continue;
        const key = declarations[i].key;
        const set = into.get(key) ?? new Set<string>();
        set.add(name);
        into.set(key, set);
      }
    }
  }

  /**
   * Find `tr("key")` calls that leave a `{name}` of `"key"` unfilled: a name
   * missing from `args: { ... }`, every name when the call passes positional
   * arguments or none, and `{count}` when it passes no `count`.
   *
   * As conservative as {@link findMissingArgs}: a spread, an `args` that is a
   * variable, or an options object it cannot read leaves the call alone.
   */
  protected findMissingNames(
    file: string,
    text: string,
    names: Map<string, Set<string>>,
  ): I18nMissingName[] {
    const found: I18nMissingName[] = [];
    for (const [key, used] of names) {
      const literal = key.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);
      const call = new RegExp(
        `\\b(tr|translate)\\s*\\(\\s*["'\`]${literal}["'\`]`,
        "g",
      );
      for (const m of text.matchAll(call)) {
        const rest = this.callTail(text, (m.index ?? 0) + m[0].length);
        if (rest === undefined) continue;
        const passed = this.passedNames(rest, m[1] === "translate");
        if (passed === undefined) continue;
        const missing = [...used].filter((name) =>
          name === "count" ? !passed.count : !passed.names?.has(name),
        );
        if (passed.names === undefined) {
          // `args` could not be read: only `{count}` is proven.
          const onlyCount = missing.filter((name) => name === "count");
          if (onlyCount.length > 0) found.push({ key, names: onlyCount, file });
          continue;
        }
        if (missing.length > 0) found.push({ key, names: missing, file });
      }
    }
    return found;
  }

  /**
   * What a call passes for named placeholders: whether it passes a `count`,
   * and the names of its `args` record (an empty set for positional or absent
   * arguments, `undefined` when `args` cannot be read). `undefined` overall
   * when the options themselves cannot be read.
   *
   * `translate(key, args, { count })` takes the arguments positionally.
   */
  protected passedNames(
    tail: string,
    positional: boolean,
  ): { count: boolean; names: Set<string> | undefined } | undefined {
    const trimmed = tail.trim();
    if (trimmed === "") return { count: false, names: new Set() };
    if (!trimmed.startsWith(",")) return undefined;
    const after = trimmed.slice(1).trimStart();

    if (positional) {
      // translate(key, args?, options?)
      let args: Set<string> | undefined;
      let rest = after;
      if (after.startsWith("[")) {
        const list = this.balanced(after, "[", "]");
        if (list === undefined) return undefined;
        args = new Set();
        rest = after.slice(list.length);
      } else if (after.startsWith("{")) {
        const obj = this.balanced(after, "{", "}");
        if (obj === undefined) return undefined;
        args = this.propertyNames(obj.slice(1, -1));
        rest = after.slice(obj.length);
      } else {
        return undefined;
      }
      rest = rest.trim();
      if (rest === "") return { count: false, names: args };
      if (!rest.startsWith(",")) return undefined;
      const opts = rest.slice(1).trim();
      if (!opts.startsWith("{")) return undefined;
      const obj = this.balanced(opts, "{", "}");
      if (obj === undefined) return undefined;
      const keys = this.propertyNames(obj.slice(1, -1));
      if (keys === undefined) return undefined;
      return { count: keys.has("count"), names: args };
    }

    if (!after.startsWith("{")) return undefined;
    const obj = this.balanced(after, "{", "}");
    if (obj === undefined) return undefined;
    const inner = obj.slice(1, -1);
    const keys = this.propertyNames(inner);
    if (keys === undefined) return undefined;
    const count = keys.has("count");
    if (!keys.has("args")) return { count, names: new Set() };

    const m = /(^|[{,\s])args\s*:\s*/.exec(inner);
    const value = m ? inner.slice(m.index + m[0].length) : "";
    if (value.startsWith("[")) return { count, names: new Set() };
    if (value.startsWith("{")) {
      const record = this.balanced(value, "{", "}");
      return {
        count,
        names: record ? this.propertyNames(record.slice(1, -1)) : undefined,
      };
    }
    return { count, names: undefined };
  }

  /**
   * The top-level property names of an object literal's body, shorthand
   * included, or `undefined` when a spread makes them unknowable.
   */
  protected propertyNames(body: string): Set<string> | undefined {
    const parts: string[] = [];
    let depth = 0;
    let quote: string | undefined;
    let current = "";
    for (let i = 0; i < body.length; i++) {
      const c = body[i];
      if (quote) {
        if (c === "\\") {
          current += c + (body[i + 1] ?? "");
          i++;
          continue;
        }
        if (c === quote) quote = undefined;
      } else if (c === '"' || c === "'" || c === "`") {
        quote = c;
      } else if (c === "(" || c === "[" || c === "{") {
        depth++;
      } else if (c === ")" || c === "]" || c === "}") {
        depth--;
      } else if (c === "," && depth === 0) {
        parts.push(current);
        current = "";
        continue;
      }
      current += c;
    }
    parts.push(current);

    const names = new Set<string>();
    for (const raw of parts) {
      const part = raw.trim();
      if (part === "") continue;
      if (part.startsWith("...")) return undefined;
      const m = /^["']?([\w$]+)["']?\s*(?::|$)/.exec(part);
      if (m) names.add(m[1]);
    }
    return names;
  }

  /**
   * Find `tr("key")` calls that pass fewer arguments than `"key"` needs.
   *
   * The failure this catches is silent in the same way a `{0}` is: the
   * placeholder reaches the user verbatim, as `up to $1 files`. Correct syntax
   * with no arguments and wrong syntax are the two halves of the same defect,
   * and neither throws.
   *
   * **Deliberately conservative: it reports only what it can prove.** A call
   * whose arguments it cannot count (a spread, a variable, a helper wrapping
   * `tr`) is skipped rather than guessed at, because a false positive in a
   * pipeline check costs more than a missed one: the first thing anyone does
   * with a check that cries wolf is stop reading it. What it does prove is the
   * common case: a call passing no `args` at all.
   */
  protected findMissingArgs(
    file: string,
    text: string,
    arity: Map<string, number>,
  ): I18nMissingArg[] {
    const found: I18nMissingArg[] = [];
    for (const [key, needs] of arity) {
      const literal = key.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);
      // The key must be the FIRST argument of a `tr(` / `translate(` call.
      // Without anchoring on the callee, a bare `"some.key"` sitting in a nav
      // array or an object literal would be read as a call with no arguments.
      const call = new RegExp(
        `\\b(?:tr|translate)\\s*\\(\\s*["'\`]${literal}["'\`]`,
        "g",
      );
      for (const m of text.matchAll(call)) {
        const rest = this.callTail(text, (m.index ?? 0) + m[0].length);
        if (rest === undefined) continue;
        const got = this.countArgs(rest);
        if (got === undefined) continue;
        if (got < needs) found.push({ key, needs, got, file });
      }
    }
    return found;
  }

  /**
   * Return the source between a call's first argument and its closing paren,
   * or `undefined` if the call does not terminate inside a sane window.
   *
   * Depth-counted rather than regex-matched: an options object routinely holds
   * nested parens and braces, and a lazy `\)` would stop at the first one.
   */
  protected callTail(text: string, from: number): string | undefined {
    let depth = 1;
    for (let i = from; i < text.length && i - from < 2000; i++) {
      const c = text[i];
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") {
        depth--;
        if (depth === 0) return text.slice(from, i);
      }
    }
    return undefined;
  }

  /**
   * Count the arguments a `tr` call passes, or `undefined` when they cannot be
   * counted with certainty.
   *
   * Two shapes are understood: `tr(key, { args: [a, b] })` and the positional
   * `translate(key, [a, b])`. Anything else (a spread, a bare identifier, a
   * computed array) returns `undefined` and the call is left alone.
   */
  protected countArgs(tail: string): number | undefined {
    const trimmed = tail.trim();
    // `tr("key")`: nothing follows the key at all. The one case worth being
    // certain about, and the one that shipped.
    if (trimmed === "") return 0;
    if (!trimmed.startsWith(",")) return undefined;

    const after = trimmed.slice(1).trimStart();
    let list: string | undefined;
    if (after.startsWith("[")) {
      list = this.balanced(after, "[", "]");
    } else if (after.startsWith("{")) {
      const m = /(^|[{,\s])args\s*:\s*\[/.exec(after);
      if (!m) {
        // An options object with no `args` key, e.g. `{ default: "…" }`.
        // Proven to pass nothing.
        return /(^|[{,\s])args\s*:/.test(after) ? undefined : 0;
      }
      list = this.balanced(after.slice(m.index + m[0].length - 1), "[", "]");
    }
    if (list === undefined) return undefined;

    const inner = list.slice(1, -1).trim();
    if (inner === "") return 0;
    // A spread contributes an unknown count; refuse to guess.
    if (inner.includes("...")) return undefined;

    let depth = 0;
    let count = 1;
    for (const c of inner) {
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") depth--;
      else if (c === "," && depth === 0) count++;
    }
    return count;
  }

  /**
   * Slice the balanced `open`…`close` region starting at index 0 of `text`.
   */
  protected balanced(
    text: string,
    open: string,
    close: string,
  ): string | undefined {
    if (text[0] !== open) return undefined;
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === open) depth++;
      else if (text[i] === close) {
        depth--;
        if (depth === 0) return text.slice(0, i + 1);
      }
    }
    return undefined;
  }

  /**
   * Resolve a relative `import("…")` specifier from `fromFile` to an absolute
   * path that was actually scanned. Returns `undefined` for bare/package
   * specifiers or targets outside the scan set. Extensionless specifiers are
   * probed against each supported source extension.
   */
  protected resolveImport(
    fromFile: string,
    spec: string,
    files: Map<string, string>,
  ): string | undefined {
    if (!spec.startsWith(".")) return undefined;
    // `join(file, "..", spec)` drops the filename then applies the relative
    // specifier, i.e. resolves against `fromFile`'s directory.
    const base = this.fs.join(fromFile, "..", spec);
    if (files.has(base)) return base;
    for (const ext of this.scanExts) {
      if (files.has(base + ext)) return base + ext;
    }
    return undefined;
  }
}
