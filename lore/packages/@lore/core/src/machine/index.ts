/**
 * The wire between Lore and Bay: the schemas and constants both sides read,
 * and nothing else.
 *
 * A computer running Bay is a machine in Lore. Bay bundles this module into
 * its one `dist/bay.js`, so it imports no server code, no ORM and no
 * database driver: only `alepha` (for `z`) and its own files. The bundle step
 * of `@alepha/bay` fails when a server input reaches it.
 *
 * @module
 */

export * from "./constants.ts";
export * from "./schemas/machineVersionSchema.ts";
export * from "./schemas/machineApiSchemas.ts";
export * from "./schemas/machineConfigSchema.ts";
export * from "./schemas/machineFrameSchemas.ts";
export * from "./schemas/machineRunnersInventorySchema.ts";
