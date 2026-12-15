import { $inject, z } from "alepha";
import { $secure } from "alepha/security";
import { $action, okSchema } from "alepha/server";

import { modelPriceInputSchema } from "../schemas/modelPriceInputSchema.ts";
import { modelPriceResourceSchema } from "../schemas/modelPriceResourceSchema.ts";
import { ModelPriceService } from "../services/ModelPriceService.ts";

/**
 * The instance's model price table, for Admin > Model prices (#E212,
 * #Q5136): what a usage entry with tokens and no dollars is priced at.
 *
 * Reads are `admin:model-price:read`, writes `admin:model-price:update`, the
 * `admin:<thing>:<verb>` shape of the other admin controllers.
 */
export class AdminModelPriceController {
  protected readonly url = "/admin/model-prices";
  protected readonly group = "admin:model-prices";
  protected readonly prices = $inject(ModelPriceService);

  public readonly findModelPrices = $action({
    method: "GET",
    path: this.url,
    group: this.group,
    use: [$secure({ permissions: ["admin:model-price:read"] })],
    description: "List the model price table, by model",
    schema: { response: z.array(modelPriceResourceSchema) },
    handler: async () => this.prices.list(),
  });

  public readonly createModelPrice = $action({
    method: "POST",
    path: this.url,
    group: this.group,
    use: [$secure({ permissions: ["admin:model-price:update"] })],
    description:
      "Add a model's price; the usage entries still unknown for it are priced",
    schema: {
      body: modelPriceInputSchema,
      response: modelPriceResourceSchema,
    },
    handler: async ({ body }) => this.prices.create(body),
  });

  public readonly updateModelPrice = $action({
    method: "PUT",
    path: `${this.url}/:id`,
    group: this.group,
    use: [$secure({ permissions: ["admin:model-price:update"] })],
    description:
      "Change a model's price; what it already priced keeps its cost",
    schema: {
      params: z.object({ id: z.uuid() }),
      body: modelPriceInputSchema,
      response: modelPriceResourceSchema,
    },
    handler: async ({ params, body }) => this.prices.update(params.id, body),
  });

  public readonly deleteModelPrice = $action({
    method: "DELETE",
    path: `${this.url}/:id`,
    group: this.group,
    use: [$secure({ permissions: ["admin:model-price:update"] })],
    description: "Remove a model's price; what it priced keeps its cost",
    schema: {
      params: z.object({ id: z.uuid() }),
      response: okSchema,
    },
    handler: async ({ params }) => {
      await this.prices.delete(params.id);
      return { ok: true };
    },
  });
}
