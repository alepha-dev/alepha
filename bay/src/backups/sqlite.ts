import { Database } from "bun:sqlite";
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
} from "node:fs";
import { extname, join, resolve } from "node:path";

import { AlephaError } from "alepha";

/**
 * What a look inside one SQLite file found: its integrity, its shape, and
 * the row counts a later backup is compared with.
 */
export interface Inspection {
  integrity: string;
  tables: number;
  pageSize?: number;
  pages?: number;
  freePages?: number;
  journalMode?: string;
  tableRows?: Array<{ table: string; rows: number }>;
  tableRowsTruncated?: boolean;
  migrations?: Array<{ table: string; count: number; last?: string }>;
}

export const inspectionOk = (i: Inspection): boolean => i.integrity === "ok";

const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "latin1");

/** Files a restore leaves beside a database, never backed up themselves. */
export const SQLITE_SIDECARS = ["-wal", "-shm", "-journal"];

const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;
const quote = (path: string) => `'${path.replaceAll("'", "''")}'`;

const candidate = (name: string): boolean =>
  ![".restoring", ...SQLITE_SIDECARS].some((s) => name.endsWith(s)) &&
  !name.includes(".before-restore-");

/** Whether a file is a SQLite database: its header, or empty with a database extension. */
export const isSqlite = (path: string): boolean => {
  const fd = openSync(path, "r");
  try {
    const head = Buffer.alloc(SQLITE_HEADER.length);
    const n = readSync(fd, head, 0, head.length, 0);
    if (n === 0)
      return [".db", ".sqlite", ".sqlite3"].includes(
        extname(path).toLowerCase(),
      );
    return n === head.length && head.equals(SQLITE_HEADER);
  } finally {
    closeSync(fd);
  }
};

/**
 * Every SQLite database under an app's `data/`, relative and sorted, and
 * what was passed over on purpose: hidden entries and symbolic links,
 * which a backup never follows.
 */
export const discoverSqlite = (
  dataDir: string,
): { files: string[]; skipped: string[] } => {
  const root = resolve(dataDir);
  const files: string[] = [];
  const skipped: string[] = [];
  if (!existsSync(root)) return { files, skipped };
  const walk = (dir: string, rel: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const relPath = rel ? `${rel}/${name}` : name;
      const st = lstatSync(path);
      if (name.startsWith(".")) {
        skipped.push(
          st.isDirectory()
            ? `${relPath}/ (hidden folder)`
            : `${relPath} (hidden file)`,
        );
        continue;
      }
      if (st.isSymbolicLink()) {
        skipped.push(`${relPath} (symbolic link)`);
        continue;
      }
      if (st.isDirectory()) walk(path, relPath);
      else if (st.isFile() && candidate(name) && isSqlite(path))
        files.push(relPath);
    }
  };
  walk(root, "");
  return { files: files.sort(), skipped: skipped.sort() };
};

const open = (path: string): Database => {
  try {
    return new Database(path, { readonly: true });
  } catch {
    // A WAL database whose -shm is missing cannot open read-only.
    return new Database(path, { readwrite: true, create: false });
  }
};

/**
 * Integrity and shape of a database; `full` adds the pages, the largest
 * tables and the migration tables, which a backup records.
 */
export const inspect = (
  path: string,
  full: boolean,
  journalMode?: string,
): Inspection => {
  const db = new Database(path, { readonly: true });
  try {
    const integrity = String(
      (db.query("PRAGMA integrity_check").get() as any).integrity_check,
    );
    const tables = Number(
      (
        db
          .query("SELECT count(*) c FROM sqlite_master WHERE type='table'")
          .get() as any
      ).c,
    );
    const out: Inspection = { integrity, tables };
    if (!full) return out;
    out.pageSize = Number(
      (db.query("PRAGMA page_size").get() as any).page_size,
    );
    out.pages = Number((db.query("PRAGMA page_count").get() as any).page_count);
    out.freePages = Number(
      (db.query("PRAGMA freelist_count").get() as any).freelist_count,
    );
    if (journalMode) out.journalMode = journalMode;
    const names = (
      db
        .query(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
        )
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    const rows: Array<{ table: string; rows: number }> = [];
    for (const name of names) {
      try {
        const c = db
          .query(`SELECT count(*) c FROM ${ident(name)}`)
          .get() as any;
        rows.push({ table: name, rows: Number(c.c) });
      } catch {
        // a virtual table whose module this SQLite lacks
      }
    }
    rows.sort((x, y) => y.rows - x.rows || x.table.localeCompare(y.table));
    out.tableRows = rows.slice(0, 50);
    if (rows.length > 50) out.tableRowsTruncated = true;
    const migrations: NonNullable<Inspection["migrations"]> = [];
    for (const name of names) {
      if (name !== "__drizzle_migrations" && !name.startsWith("migrations_"))
        continue;
      try {
        const cols = new Set(
          (
            db.query(`PRAGMA table_info(${ident(name)})`).all() as Array<{
              name: string;
            }>
          ).map((c) => c.name),
        );
        const count = Number(
          (db.query(`SELECT count(*) c FROM ${ident(name)}`).get() as any).c,
        );
        const m: (typeof migrations)[number] = { table: name, count };
        const col = ["name", "hash", "created_at"].find((c) => cols.has(c));
        if (col) {
          const last = db
            .query(
              `SELECT ${ident(col)} v FROM ${ident(name)} ORDER BY rowid DESC LIMIT 1`,
            )
            .get() as { v: unknown } | null;
          if (typeof last?.v === "string" || typeof last?.v === "number")
            m.last = String(last.v);
        }
        migrations.push(m);
      } catch {
        // not the shape we know
      }
    }
    if (migrations.length) out.migrations = migrations;
    return out;
  } finally {
    db.close(true);
  }
};

/**
 * A hot, consistent copy of a live database: `VACUUM INTO` reads one
 * snapshot of it while the app keeps writing, and the copy is checked
 * before it is trusted.
 */
export const snapshot = (src: string, dest: string): Inspection => {
  if (resolve(src) === resolve(dest))
    throw new AlephaError(
      `snapshot source and destination are the same file: ${src}`,
    );
  if (existsSync(dest))
    throw new AlephaError(`snapshot destination already exists: ${dest}`);
  const db = open(src);
  let journalMode: string;
  try {
    journalMode = String(
      (db.query("PRAGMA journal_mode").get() as any).journal_mode,
    );
    db.run(`VACUUM INTO ${quote(dest)}`);
  } finally {
    db.close(true);
  }
  const got = inspect(dest, true, journalMode);
  if (!inspectionOk(got))
    throw new AlephaError(
      `the snapshot of ${src} failed its integrity check: ${got.integrity}`,
    );
  return got;
};

export const verify = (path: string): Inspection => inspect(path, false);
