import { AlephaError } from "alepha";

import type { CapabilityKey } from "../schemas/capabilityKeySchema.ts";
import type { ExportFilters } from "../schemas/exportFiltersSchema.ts";
import type { ExportFormat } from "../schemas/exportFormatSchema.ts";
import type { ExportKind } from "../schemas/exportKindSchema.ts";
import type { ExportPart } from "./ExportBundle.ts";

/**
 * What a project export can hold, kind by kind (#E198). Core reads no
 * module's table: Plan registers `quests` and `epics`, Remember `folios`,
 * each with the capability that must be on and the permission its reader
 * must hold.
 */
export class ExportSourceRegistry {
  protected readonly sources = new Map<ExportKind, ExportSource>();

  public register(source: ExportSource): void {
    if (this.sources.has(source.kind)) {
      throw new AlephaError(
        `Export source '${source.kind}' is registered twice`,
      );
    }
    this.sources.set(source.kind, source);
  }

  public get(kind: ExportKind): ExportSource | undefined {
    return this.sources.get(kind);
  }

  public all(): ExportSource[] {
    return [...this.sources.values()];
  }
}

/**
 * One kind of a project export: who may have it, and how it is read.
 */
export interface ExportSource {
  kind: ExportKind;
  capability: CapabilityKey;
  /**
   * The permission a reader holds to export this kind, the one that reads
   * it anywhere else.
   */
  permission: string;
  /**
   * The formats this kind is written in. Every kind writes `md`; only
   * quests write `csv`.
   */
  formats: ExportFormat[];
  read: (request: ExportReadRequest) => Promise<ExportPart>;
}

/**
 * What a source reads for one export, already gated.
 */
export interface ExportReadRequest {
  projectId: number;
  format: ExportFormat;
  filters: ExportFilters;
  /**
   * The global id of the epic `filters.epic` names, resolved once.
   */
  epicId?: number;
  /**
   * A person as this export may name them: their email for an exporter
   * holding `member:read`, their public name otherwise (#Q3794).
   */
  name: (user?: ExportPerson | null) => string;
  /**
   * Aborted when the job is cancelled or times out.
   */
  signal?: AbortSignal;
}

/**
 * A person as a source has them, from the `users` table.
 */
export interface ExportPerson {
  email?: string | null;
  username?: string | null;
}
