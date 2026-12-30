import { z } from "alepha";

/**
 * A member's pinned sessions by room id, the first on top. The bound only
 * stops abuse: a list has no page, and a session starts pinned.
 */
export const chatPinOrderSchema = z.array(z.uuid()).max(5000);
