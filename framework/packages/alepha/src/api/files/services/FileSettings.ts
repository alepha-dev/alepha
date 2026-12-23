import { z } from "alepha";
import { $parameter } from "alepha/api/parameters";

/**
 * Runtime-editable limits of the files module, the `api.files` parameter:
 * an operator tunes how large one upload may be without a redeploy, from
 * System > Files on the admin Parameters page.
 *
 * A `$storage` still declares its own `maxSize`, and it stays the ceiling:
 * this parameter can only tighten it, per storage or app-wide. A raise goes
 * through the declaration, because the transport grants that budget to a
 * request before `$secure` has run, and an admin form is no place to hand
 * anonymous callers more memory.
 *
 * Read through the parameter's per-isolate cache: {@link FileSettings.load}
 * is a database read once, then a cached promise (revalidated every 30 s on
 * serverless), so an upload never pays a query for it.
 */
export class FileSettings {
  public readonly parameter = $parameter({
    name: "api.files",
    description: "Upload size limits of the files module.",
    schema: z.object({
      /**
       * ⚠️ Optional, like every key here: `ParameterProvider` returns a
       * version saved under an older schema as it was stored, so a key
       * added later comes back missing from an override already saved.
       */
      maxFileSize: z
        .integer()
        .min(1)
        .optional()
        .describe(
          "Largest one uploaded file may be, in megabytes, in every storage. It only lowers: a storage declared smaller keeps its own limit. Unset leaves each storage at its own limit.",
        )
        .meta({ title: "Largest file, in MB" }),
      storages: z
        .array(
          z.object({
            name: z
              .text({ maxLength: 200 })
              .describe("The storage's name, as its `$storage` declares it.")
              .meta({ title: "Storage" }),
            maxSize: z
              .integer()
              .min(1)
              .describe(
                "Largest one file may be in this storage, in megabytes. It only lowers: a value above the size the storage declares is held at that size.",
              )
              .meta({ title: "Largest file, in MB" }),
          }),
        )
        .optional()
        .describe(
          "Per-storage limit on one file, tighter than what the code declares. A storage absent from this list keeps its declared limit.",
        )
        .meta({ title: "Limit per storage" }),
    }),
    default: {},
  });

  /**
   * The value as this isolate last loaded it, or the compiled default.
   * Synchronous, for the transport's size budget: something on the same
   * path calls {@link FileSettings.load} first.
   */
  public get current() {
    return this.parameter.cachedCurrentContent;
  }

  /**
   * The value an operator saved, loaded on first use and cached.
   */
  public load() {
    return this.parameter.get();
  }

  /**
   * The size ceiling of one file in the storage `name`, in megabytes: the
   * smallest of what it declares, its override and the app-wide
   * `maxFileSize`. Never above `declared`. Reads {@link FileSettings.current}.
   */
  public maxSizeOf(name: string, declared: number): number {
    const settings = this.current;
    const override = settings.storages?.find((s) => s.name === name)?.maxSize;
    return Math.min(
      declared,
      override ?? declared,
      settings.maxFileSize ?? declared,
    );
  }
}
