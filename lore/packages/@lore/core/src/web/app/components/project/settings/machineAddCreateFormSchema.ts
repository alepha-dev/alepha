import { z } from "alepha";

/**
 * Form schema for creating a new machine by slug inside the Add Machine dialog
 * (#Q5656).
 */
export const machineAddCreateFormSchema = z.object({
  slug: z.string().min(1).max(64),
});
