import { type Infer, z } from "alepha";

import { cardActionsBlockSchema } from "./cardActionsBlockSchema.ts";
import { cardChartBlockSchema } from "./cardChartBlockSchema.ts";
import { cardChoiceBlockSchema } from "./cardChoiceBlockSchema.ts";
import { cardCodeBlockSchema } from "./cardCodeBlockSchema.ts";
import { cardDiffBlockSchema } from "./cardDiffBlockSchema.ts";
import { cardFieldBlockSchema } from "./cardFieldBlockSchema.ts";
import { cardFormBlockSchema } from "./cardFormBlockSchema.ts";
import { cardProgressBlockSchema } from "./cardProgressBlockSchema.ts";
import { cardRefBlockSchema } from "./cardRefBlockSchema.ts";
import { cardStatBlockSchema } from "./cardStatBlockSchema.ts";
import { cardTableBlockSchema } from "./cardTableBlockSchema.ts";
import { cardTextBlockSchema } from "./cardTextBlockSchema.ts";

/**
 * Every block a card may hold (#E249): the closed catalog, discriminated on
 * `type` (a union of objects, each with its literal `type`: Alepha's `z` has
 * no discriminated union). Display blocks `text`, `stat`, `table`, `chart`, `progress`,
 * `ref`, `diff`, `code`; input blocks `actions`, `choice`, `field`, `form`.
 * A block of any other type is refused by `card_show`.
 */
export const cardBlockSchema = z.union([
  cardTextBlockSchema,
  cardStatBlockSchema,
  cardTableBlockSchema,
  cardChartBlockSchema,
  cardProgressBlockSchema,
  cardRefBlockSchema,
  cardDiffBlockSchema,
  cardCodeBlockSchema,
  cardActionsBlockSchema,
  cardChoiceBlockSchema,
  cardFieldBlockSchema,
  cardFormBlockSchema,
]);

export type CardBlock = Infer<typeof cardBlockSchema>;
