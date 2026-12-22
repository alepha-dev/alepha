/**
 * The kinds of file Lore draws an icon for.
 */
export const FILE_KINDS = [
  "ts",
  "js",
  "tsx",
  "jsx",
  "json",
  "css",
  "html",
  "md",
  "readme",
  "agents",
  "yml",
  "toml",
  "config",
  "tsconfig",
  "lock",
  "env",
  "sql",
  "image",
  "svg",
  "sh",
  "git",
  "docker",
  "test",
  "package",
  "bun",
  "lint",
  "editor",
  "mcp",
  "lore",
  "alepha",
  "license",
  "pdf",
  "font",
  "audio",
  "video",
  "zip",
  "binary",
  "text",
] as const;

export type FileKind = (typeof FILE_KINDS)[number];

const EXTENSIONS: Record<string, FileKind> = {
  ts: "ts",
  mts: "ts",
  cts: "ts",
  js: "js",
  mjs: "js",
  cjs: "js",
  tsx: "tsx",
  jsx: "jsx",
  json: "json",
  jsonc: "json",
  css: "css",
  scss: "css",
  html: "html",
  xml: "html",
  md: "md",
  mdx: "md",
  yml: "yml",
  yaml: "yml",
  toml: "toml",
  ini: "config",
  lock: "lock",
  sql: "sql",
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
  ico: "image",
  avif: "image",
  svg: "svg",
  sh: "sh",
  zsh: "sh",
  bash: "sh",
  pdf: "pdf",
  woff: "font",
  woff2: "font",
  ttf: "font",
  otf: "font",
  mp3: "audio",
  wav: "audio",
  ogg: "audio",
  mp4: "video",
  webm: "video",
  mov: "video",
  zip: "zip",
  gz: "zip",
  tgz: "zip",
  bin: "binary",
  wasm: "binary",
};

/**
 * A path's kind: its full name first (`package.json`, `AGENTS.md`), then its
 * suffix (`.spec.ts`), then its extension. Anything else is plain text.
 */
export const fileKindOf = (path: string): FileKind => {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (/\.(spec|test)\.[cm]?[jt]sx?$/.test(name)) return "test";
  if (name === "package.json") return "package";
  if (name.startsWith("readme")) return "readme";
  if (name === "agents.md" || name === "claude.md") return "agents";
  if (name === "lore.json") return "lore";
  if (name.startsWith("alepha.config")) return "alepha";
  if (name.startsWith("tsconfig")) return "tsconfig";
  if (name.startsWith("bunfig")) return "bun";
  if (/^(bun|yarn|package-lock|pnpm-lock).*(lock|lockb|json|yaml)$/.test(name))
    return "lock";
  if (name.startsWith(".env")) return "env";
  if (name.startsWith(".git")) return "git";
  if (name === ".mcp.json") return "mcp";
  if (/oxlint|oxfmt|eslint|prettier|biome/.test(name)) return "lint";
  if (name === ".editorconfig") return "editor";
  if (name.startsWith("dockerfile") || name.startsWith("docker-compose"))
    return "docker";
  if (name.startsWith("license")) return "license";
  if (/\.config\.[cm]?[jt]s$/.test(name)) return "config";
  const ext = name.slice(name.lastIndexOf(".") + 1);
  return Object.hasOwn(EXTENSIONS, ext) ? EXTENSIONS[ext]! : "text";
};
