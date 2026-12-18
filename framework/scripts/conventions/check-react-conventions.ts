import { readFileSync } from "node:fs";

import { parseAst } from "rolldown/parseAst";

import { stripLiterals } from "./strip-literals.ts";

export interface ReactComponentShapeOptions {
  /**
   * `.tsx` files to check (specs and fixtures already filtered out).
   */
  files: string[];
  /**
   * Files allowed to declare more than one component (compound primitive
   * families), matched against each file path after stripping `stripPrefix`.
   */
  compoundFiles?: Set<string>;
  /**
   * Prefix stripped from file paths before checking `compoundFiles`.
   */
  stripPrefix?: string;
}

const COMPONENT_NAME = "[A-Z][a-z][A-Za-z0-9]*";
const FUNCTION_COMPONENT = new RegExp(
  `^(?:export\\s+(?:default\\s+)?)?(?:async\\s+)?function\\s+(${COMPONENT_NAME})\\s*[<(]`,
);
const ARROW_COMPONENT = new RegExp(
  `^(?:export\\s+)?const\\s+(${COMPONENT_NAME})\\s*=\\s*(?:<[^=]*?>\\s*)?\\(`,
);
const MEMO_WRAPPER = new RegExp(
  `^(?:export\\s+)?const\\s+(${COMPONENT_NAME})\\s*=\\s*(?:React\\.)?memo\\(\\s*(${COMPONENT_NAME})\\s*\\)`,
);

/**
 * The text between the parameter list's parentheses, starting at the `(` at
 * `open` in the stripped source. Balanced on `()`, `{}` and `[]`, so a default
 * value (`= {}`) and a function type inside a generic stay inside.
 */
const parameterList = (code: string, open: number): string => {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const ch = code[i];
    if (ch === "(" || ch === "{" || ch === "[") depth++;
    if (ch === ")" || ch === "}" || ch === "]") depth--;
    if (depth === 0) return code.slice(open + 1, i);
  }
  return code.slice(open + 1);
};

/**
 * Enforce React component conventions:
 * 1. Arrow components only (no PascalCase `function X(`).
 * 2. Props are not destructured in the parameter list.
 * 3. Props are named `props: <Name>Props`, declared as `export interface` or
 *    `export type` in the same file.
 * 4. One component per file (except `compoundFiles`).
 * 5. `createContext` requires a `Context exemption:` comment directly above it.
 */
export const checkReactComponentShape = (
  options: ReactComponentShapeOptions,
): string[] => {
  const compoundFiles = options.compoundFiles ?? new Set<string>();
  const prefix = options.stripPrefix ?? "";
  const violations: string[] = [];

  for (const file of options.files) {
    const rel =
      prefix && file.startsWith(prefix) ? file.slice(prefix.length) : file;
    const raw = readFileSync(file, "utf8");
    const code = stripLiterals(raw);
    const lines = code.split("\n");
    const lineStarts: number[] = [];
    lines.reduce((offset, line) => {
      lineStarts.push(offset);
      return offset + line.length + 1;
    }, 0);

    const memoImpl = new Map<string, string>(); // impl -> wrapper
    for (const line of lines) {
      const memo = MEMO_WRAPPER.exec(line);
      if (memo) memoImpl.set(memo[2] as string, memo[1] as string);
    }

    const components: string[] = [];
    lines.forEach((line, index) => {
      const at = `  ${file}:${index + 1}`;
      const fn = FUNCTION_COMPONENT.exec(line);
      const arrow = fn ? null : ARROW_COMPONENT.exec(line);
      if (!fn && !arrow) return;
      const name = (fn ?? arrow)?.[1] as string;
      const component = memoImpl.get(name) ?? name;
      components.push(component);

      if (fn) {
        violations.push(
          `${at}\n    → \`function ${name}\`; write it as \`const ${name} = (props: ${component}Props) => { ... }\``,
        );
      }

      const head = (fn ?? arrow)?.[0] as string;
      const open = (lineStarts[index] as number) + head.lastIndexOf("(");
      const params = parameterList(code, open).trim().replace(/,$/, "").trim();
      if (params === "") return;

      if (params.startsWith("{")) {
        violations.push(
          `${at}\n    → \`${name}\` destructures its props in the parameter list; take \`props: ${component}Props\` and destructure in the body`,
        );
        return;
      }

      const typed =
        /^props\??\s*:\s*([A-Za-z_$][\w$]*)\s*(?:<[\s\S]*>)?\s*(?:=[\s\S]*)?$/.exec(
          params,
        );
      const expected = `${component}Props`;
      if (typed?.[1] !== expected) {
        violations.push(
          `${at}\n    → \`${name}\` takes \`${params.replace(/\s+/g, " ").slice(0, 60)}\`; take \`props: ${expected}\``,
        );
        return;
      }
      if (
        !new RegExp(
          `^export\\s+(?:interface|type)\\s+${expected}\\b`,
          "m",
        ).test(code)
      ) {
        violations.push(
          `${at}\n    → \`${expected}\` is not declared in this file as an \`export interface\` or \`export type\``,
        );
      }
    });

    const distinct = [...new Set(components)];
    if (distinct.length > 1 && !compoundFiles.has(rel)) {
      violations.push(
        `  ${file}\n    → ${distinct.length} components (${distinct.join(", ")}); one per file, an internal one named with this file's prefix`,
      );
    }

    const rawLines = raw.split("\n");
    lines.forEach((line, index) => {
      if (!/\bcreateContext\s*[<(]/.test(line)) return;
      let start = index;
      while (start > 0 && /[=(]\s*$/.test(lines[start - 1] ?? "")) start--;
      const comment: string[] = [];
      for (let i = start - 1; i >= 0; i--) {
        const text = (rawLines[i] ?? "").trim();
        if (!/^(\/\/|\/\*|\*)/.test(text)) break;
        comment.push(text);
      }
      if (!comment.some((text) => text.includes("Context exemption:"))) {
        violations.push(
          `  ${file}:${index + 1}\n    → \`createContext\` without a \`Context exemption:\` comment directly above it`,
        );
      }
    });
  }

  return violations;
};

const PENDING_FLAG =
  /\b(loading|pending|submitting|saving|uploading|busy|running)\b/;

/**
 * A `<Button>` that starts async work (`type="submit"`, or an `onClick` that
 * calls `.run(` or `submit(`) and disables on a pending flag must pass
 * `loading` rather than `disabled` alone (#Q4552).
 */
export const checkBusyButtons = (files: string[]): string[] => {
  const violations: string[] = [];

  for (const file of files) {
    const source = readFileSync(file, "utf8");
    if (!source.includes("<Button")) continue;
    const ast = parseAst(source, { lang: "tsx" });
    const visit = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const child of node) visit(child);
        return;
      }
      const element = node as {
        type?: string;
        start?: number;
        name?: { type?: string; name?: string };
        attributes?: Array<{
          type?: string;
          name?: { name?: string };
          value?: {
            type?: string;
            start?: number;
            end?: number;
            value?: string;
          };
        }>;
      };
      if (
        element.type === "JSXOpeningElement" &&
        element.name?.type === "JSXIdentifier" &&
        element.name.name === "Button"
      ) {
        const attribute = (name: string) =>
          element.attributes?.find(
            (item) => item.type === "JSXAttribute" && item.name?.name === name,
          );
        const text = (name: string): string => {
          const value = attribute(name)?.value;
          if (!value) return "";
          if (value.type === "Literal") return String(value.value);
          return source.slice(value.start ?? 0, value.end ?? 0);
        };
        const submits =
          text("type") === "submit" ||
          /\.run\(|\bsubmit\(/.test(text("onClick"));
        if (
          submits &&
          PENDING_FLAG.test(text("disabled")) &&
          !attribute("loading")
        ) {
          const line = source.slice(0, element.start ?? 0).split("\n").length;
          violations.push(
            `  ${file}:${line}\n    → disabled={${text("disabled").replace(/^\{|\}$/g, "")}} without loading`,
          );
        }
      }
      for (const value of Object.values(node)) {
        if (value && typeof value === "object") visit(value);
      }
    };
    visit(ast.body);
  }

  return violations;
};

const INTERACTIVE_SURFACE_TOKEN =
  /\b(?:hover|focus|focus-visible|active|data-highlighted|data-\[selected\]|data-\[active\]|data-\[state=open\]|data-open|group-hover(?:\/[\w-]+)?|group-data-\[selected\](?:\/[\w-]+)?):bg-(?:accent|muted)(?:\/\d+)?(?![\w-])/;

/**
 * Interactive hover, focus, highlighted, and selected states must use
 * `bg-hover` / `bg-hover-weak`, never `bg-accent` or `bg-muted` (in dark mode
 * `accent` equals `muted`, so hovered or selected items vanish against muted
 * surfaces — see `@alepha/ui/src/styles.css` and AGENTS.md, Surfaces).
 *
 * A genuine exception carries `// Surface token exemption: <reason>` on the
 * line above or at the end of the line.
 */
export const checkSurfaceTokens = (files: string[]): string[] => {
  const violations: string[] = [];

  for (const file of files) {
    const raw = readFileSync(file, "utf8");
    const lines = raw.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      const trimmed = line.trim();
      if (
        trimmed.startsWith("//") ||
        trimmed.startsWith("*") ||
        trimmed.startsWith("/*")
      ) {
        continue;
      }
      const match = INTERACTIVE_SURFACE_TOKEN.exec(line);
      if (!match) continue;
      const prev = lines[i - 1] ?? "";
      if (
        line.includes("Surface token exemption:") ||
        prev.includes("Surface token exemption:")
      ) {
        continue;
      }
      violations.push(
        `  ${file}:${i + 1}\n    → \`${match[0]}\` on an interactive state; use \`bg-hover\` (selected/highlighted/focused) or \`bg-hover-weak\` (hover) instead`,
      );
    }
  }

  return violations;
};
