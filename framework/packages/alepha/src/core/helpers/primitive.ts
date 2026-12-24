import { __alephaRef, KIND, MODULE } from "alepha/internal";

import { Alepha } from "../Alepha.ts";
import { AlephaError } from "../errors/AlephaError.ts";
import type { InstantiableClass, Service } from "../interfaces/Service.ts";
import { $context } from "../primitives/$context.ts";
import type { PrimitiveSide } from "./ContainerGraph.ts";

// ---------------------------------------------------------------------------------------------------------------------

export interface PrimitiveArgs<T extends object = {}> {
  options: T;
  alepha: Alepha;
  service: InstantiableClass<Service>;
}

export interface PrimitiveConfig {
  propertyKey: string;
  service: InstantiableClass<Service>;
}

export abstract class Primitive<T extends object = {}> {
  /**
   * What this kind means for the class holding it: `table` (served on
   * request), `boot` (acts at boot) or `inert` (does nothing until called).
   * Undeclared counts as `boot`. See {@link PrimitiveSide}.
   */
  public static readonly side?: PrimitiveSide;

  protected readonly alepha: Alepha;

  public readonly options: T;
  public readonly config: PrimitiveConfig;

  constructor(args: PrimitiveArgs<T>) {
    this.alepha = args.alepha;
    this.options = args.options;
    this.config = {
      propertyKey: "",
      service: args.service,
    };
  }

  /**
   * Called automatically by Alepha after the primitive is created.
   */
  protected onInit(): void {
    // this method can be overridden by subclasses to perform initialization logic.
    // - use onInit instead of the constructor when you need to access `config.propertyKey`
    // - onInit must be synchronous
  }

  /**
   * Override (partially) the options of this primitive.
   *
   * Options are shallow-merged into the existing options: fields not present
   * in `partial` are preserved. Must be called BEFORE `alepha.start()`, and
   * throws once the container has started, except in the constructor of the
   * class holding the primitive: a built app creates some classes on their
   * first request.
   *
   * What matters is when the primitive reads its options:
   *
   * - A `$page` reads them during start-up, so both forms below work.
   * - A `$job`, a `$hook` or an `$action` reads them in `onInit`, as soon as
   *   the class holding it is created. Only the subclass form is early
   *   enough: on an instance, the schedule, the event and the route stay as
   *   declared, and nothing reports it.
   * - The `handler` and `use` of a `$job`, an `$action` or any other
   *   pipeline (`PipelinePrimitive`) are replaced by both forms, in the
   *   route or the registration that already exists. `use` is replaced whole:
   *   the middlewares it listed, a `$secure()` included, no longer run.
   *
   * Typical use case: customize a built-in primitive from a module without
   * forking the whole module.
   *
   * @example Instance-level override
   * ```ts
   * const auth = alepha.inject(AuthRouter);
   * auth.login.override({ lazy: () => import("./MyLogin.tsx") });
   * ```
   *
   * @example Subclass override (constructor body, after super())
   * ```ts
   * class MyAuthRouter extends AuthRouter {
   *   constructor() {
   *     super();
   *     this.login.override({ lazy: () => import("./MyLogin.tsx") });
   *   }
   * }
   * ```
   */
  public override(partial: Partial<T>): this {
    if (this.alepha.isStarted() && !this.isOwnerUnderConstruction()) {
      throw new AlephaError(
        `Cannot override primitive '${this.config.propertyKey}' after Alepha has started. Call override() before alepha.start() / run().`,
      );
    }
    Object.assign(this.options, partial);
    return this;
  }

  /**
   * Whether the class declaring this primitive is still in its constructor,
   * so nothing has read the options yet. A pure controller of a built app
   * gets there after start, on its first request (#Q6311).
   *
   * The container names the property, then calls `onInit`, once the
   * constructor has returned: a name means the options may be in use.
   */
  protected isOwnerUnderConstruction(): boolean {
    return (
      this.config.propertyKey === "" &&
      __alephaRef.alepha === this.alepha &&
      __alephaRef.service === this.config.service
    );
  }
}

// ---------------------------------------------------------------------------------------------------------------------

export type PrimitiveFactoryLike<T extends object = any> = {
  (options: T): any;
  [KIND]: any;
};

export const createPrimitive = <TPrimitive extends Primitive>(
  primitive: InstantiableClass<TPrimitive> & { [MODULE]?: Service },
  options: TPrimitive["options"],
): TPrimitive => {
  const { alepha, service } = $context();

  if (MODULE in primitive && primitive[MODULE]) {
    alepha.with(primitive[MODULE]);
  }

  return alepha.inject(primitive, {
    lifetime: "transient",
    args: [
      {
        options,
        alepha: alepha,
        service: service ?? Alepha,
      },
    ],
  });
};
