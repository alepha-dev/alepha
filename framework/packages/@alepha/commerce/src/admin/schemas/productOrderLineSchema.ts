import { type Infer, z } from "alepha";

import { orderItems } from "../../entities/orderItems.ts";

/**
 * An order line as the catalogue shows it: the line, plus its order's context.
 */
export const productOrderLineSchema = orderItems.schema.extend({
  orderNumber: z.text().optional(),
  orderStatus: z.text().optional(),
  orderCreatedAt: z.text().optional(),
  orderCurrency: z.text().optional(),
});

/**
 * What the Orders tab renders. Inferred from the response schema rather than
 * reusing `OrderService.ProductOrderLine`: the status crosses the wire as plain
 * text, so the service's enum type would promise the client a narrowing the
 * payload does not carry.
 */
export type AdminProductOrderLine = Infer<typeof productOrderLineSchema>;
