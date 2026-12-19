import { z } from "alepha";

/**
 * Form schema for borrowing an existing machine from another project inside
 * the Add Machine dialog (#Q5656).
 */
export const machineAddBorrowFormSchema = z.object({
  machineId: z.string().optional(),
});
