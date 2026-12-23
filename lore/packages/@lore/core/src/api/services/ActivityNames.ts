import { $repository } from "alepha/orm";

import { machines } from "../entities/machines.ts";
import { projects } from "../entities/projects.ts";
import { users } from "../entities/users.ts";

/**
 * The names of what Core's datasets key by id, for the admin analytics page
 * (#Q6251). An id with no row, deleted or never one, is left out: the page
 * then shows it as it is stored.
 */
export class ActivityNames {
  protected readonly projectRows = $repository(projects);
  protected readonly userRows = $repository(users);
  protected readonly machineRows = $repository(machines);

  public async projects(ids: string[]): Promise<Record<string, string>> {
    const wanted = ids.filter((id) => /^\d{1,9}$/.test(id)).map(Number);
    if (wanted.length === 0) return {};
    const rows = await this.projectRows.findMany({
      columns: ["id", "title"],
      where: { id: { inArray: wanted } },
    });
    return Object.fromEntries(rows.map((row) => [String(row.id), row.title]));
  }

  public async people(ids: string[]): Promise<Record<string, string>> {
    const wanted = this.uuids(ids);
    if (wanted.length === 0) return {};
    const rows = await this.userRows.findMany({
      columns: ["id", "firstName", "lastName", "username"],
      where: { id: { inArray: wanted } },
    });
    return Object.fromEntries(
      rows.flatMap((row) => {
        const name =
          [row.firstName, row.lastName].filter(Boolean).join(" ") ||
          row.username;
        return name ? [[row.id, name]] : [];
      }),
    );
  }

  public async machines(ids: string[]): Promise<Record<string, string>> {
    const wanted = this.uuids(ids);
    if (wanted.length === 0) return {};
    const rows = await this.machineRows.findMany({
      columns: ["id", "slug", "label"],
      where: { id: { inArray: wanted } },
    });
    return Object.fromEntries(
      rows.map((row) => [row.id, row.label || row.slug]),
    );
  }

  /**
   * A dimension also holds words (`system`, `anon`), which Postgres refuses
   * to compare with a `uuid` column.
   */
  protected uuids(ids: string[]): string[] {
    return ids.filter((id) =>
      /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id),
    );
  }
}
