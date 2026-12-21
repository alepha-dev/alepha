import { AlephaError } from "alepha";
import type { ComponentType } from "react";

/**
 * Core's slot for a free-text agent run (#Q5854): a page of core's (a
 * machine's alerts) hands its words to an agent job on an Agent host, with
 * the host, account and model picked in a dialog. The dialog and the run
 * are `@lore/prompts`', which fills this slot at boot. Unfilled, the page
 * offers no Run.
 */
export class AgentTextRunSlot {
  protected filler?: AgentTextRunFiller;

  public fill(filler: AgentTextRunFiller): void {
    if (this.filler) {
      throw new AlephaError("The agent text run slot is already filled");
    }
    this.filler = filler;
  }

  /**
   * The dialog a page renders, or undefined while unfilled.
   */
  public get Dialog(): ComponentType<AgentTextRunDialogProps> | undefined {
    return this.filler?.Dialog;
  }
}

export interface AgentTextRunFiller {
  Dialog: ComponentType<AgentTextRunDialogProps>;
}

export interface AgentTextRunDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  projectSlug: string;
  /**
   * What the dialog's title names.
   */
  title: string;
  /**
   * The words the agent runs, as given.
   */
  text: string;
}
