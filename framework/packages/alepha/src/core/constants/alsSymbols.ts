export const ALS_PARENT = Symbol("als.parent");

/**
 * Marks a layer `AlsProvider.nest` opened, so a `"fork"` read knows it may
 * read through it to the `run()` layer beneath.
 */
export const ALS_NESTED = Symbol("als.nested");

/**
 * Marks a layer `AlsProvider.overlay` opened: it holds one value, and every
 * write and every `"current"` / `"parent"` read goes past it to the layer
 * beneath, as if it were not there.
 */
export const ALS_OVERLAY = Symbol("als.overlay");
