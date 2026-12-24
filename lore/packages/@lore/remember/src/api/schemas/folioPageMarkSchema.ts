import { z } from "alepha";

/**
 * A random mark an open table draws for itself and sends with its writes, so
 * it knows the live frame of its own write (`FolioChangedFrame.page`) from one
 * made in another tab. It names nobody and is never stored.
 */
export const folioPageMarkSchema = z.string().min(1).max(64).optional();
