import { projects } from "@lore/core/schemas";
import { $repository } from "alepha/orm";

import { monitors } from "../entities/monitors.ts";
import { sigilErrorGroups } from "../entities/sigilErrorGroups.ts";
import { sigils } from "../entities/sigils.ts";

/**
 * The names of what Ship's datasets key by id, for the admin analytics page
 * (#Q6251). An app and a monitor carry their project: two projects may both
 * have a `web/production`. An id with no row is left out, and the page shows
 * it as it is stored.
 */
export class SigilNames {
  protected readonly sigilRows = $repository(sigils);
  protected readonly monitorRows = $repository(monitors);
  protected readonly groupRows = $repository(sigilErrorGroups);
  protected readonly projectRows = $repository(projects);

  public async apps(ids: string[]): Promise<Record<string, string>> {
    const wanted = this.uuids(ids);
    if (wanted.length === 0) return {};
    return this.named(
      await this.sigilRows.findMany({
        columns: ["id", "name", "projectId"],
        where: { id: { inArray: wanted } },
      }),
    );
  }

  public async monitors(ids: string[]): Promise<Record<string, string>> {
    const wanted = this.uuids(ids);
    if (wanted.length === 0) return {};
    return this.named(
      await this.monitorRows.findMany({
        columns: ["id", "name", "projectId"],
        where: { id: { inArray: wanted } },
      }),
    );
  }

  /**
   * One fingerprint may be a group in several apps, all of the same failure.
   */
  public async errors(fingerprints: string[]): Promise<Record<string, string>> {
    const wanted = fingerprints.filter(Boolean);
    if (wanted.length === 0) return {};
    const rows = await this.groupRows.findMany({
      columns: ["fingerprint", "name", "message"],
      where: { fingerprint: { inArray: wanted } },
    });
    return Object.fromEntries(
      rows.map((row) => [
        row.fingerprint,
        `${row.name}: ${row.message}`.slice(0, 160),
      ]),
    );
  }

  protected async named(
    rows: Array<{ id: string; name: string; projectId: number }>,
  ): Promise<Record<string, string>> {
    if (rows.length === 0) return {};
    const owners = await this.projectRows.findMany({
      columns: ["id", "title"],
      where: { id: { inArray: [...new Set(rows.map((it) => it.projectId))] } },
    });
    const titles = new Map(owners.map((it) => [it.id, it.title]));
    return Object.fromEntries(
      rows.map((row) => {
        const project = titles.get(row.projectId);
        return [row.id, project ? `${row.name} (${project})` : row.name];
      }),
    );
  }

  protected uuids(ids: string[]): string[] {
    return ids.filter((id) =>
      /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id),
    );
  }
}
