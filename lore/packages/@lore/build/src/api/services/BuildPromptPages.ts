import { PromptRegistry } from "@lore/core/api";
import { $inject } from "alepha";

/**
 * Build's page a prompt can be pinned to: the Dependencies tab (#Q6635),
 * offered while the project has Build on.
 */
export class BuildPromptPages {
  protected readonly registry = $inject(PromptRegistry);

  constructor() {
    this.registry.registerPage({
      key: "dependencies",
      label: "Dependencies",
      needs: { capability: "build" },
    });
  }
}
