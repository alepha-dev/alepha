import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { Check, ChevronsUpDown } from "lucide-react";

import type { StackResource } from "../../../../../api/schemas/stackResourceSchema.ts";
import { stackHealth } from "./stackHealth.ts";
import { stackLabel } from "./stackLabel.ts";
import StackStatusDot from "./StackStatusDot.tsx";

export interface StackSwitcherProps {
  stacks: StackResource[];
  environmentId: string;
  label: string;
  /**
   * Where another environment opens: the tab that is open now.
   */
  hrefOf: (stack: string, env: string) => string;
}

/**
 * The name of the open stack environment, and the project's others under it.
 * Just the name when there is no other to go to.
 */
const StackSwitcher = (props: StackSwitcherProps) => {
  const { tr } = useI18n();
  const all = props.stacks.flatMap((stack) =>
    stack.environments.map((environment) => ({ stack, environment })),
  );
  if (all.length <= 1) {
    return <>{props.label}</>;
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="hover:bg-hover-weak data-popup-open:bg-hover focus-visible:ring-ring/50 -mx-2 inline-flex max-w-full items-center gap-2 rounded-md px-2 py-1 outline-none focus-visible:ring-[3px]"
        aria-label={tr("stacks.switch", { args: [props.label] })}
        data-testid="stack-switcher"
      >
        <span className="truncate">{props.label}</span>
        <ChevronsUpDown
          className="text-muted-foreground size-4 shrink-0"
          aria-hidden
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-64">
        {all.map(({ stack, environment }) => (
          <DropdownMenuItem
            key={environment.id}
            render={<Link href={props.hrefOf(stack.name, environment.env)} />}
          >
            <StackStatusDot state={stackHealth(environment.serviceStates)} />
            <span className="flex-1 truncate">
              {stackLabel(stack.name, environment.env)}
            </span>
            {environment.id === props.environmentId ? (
              <Check className="size-4" aria-hidden />
            ) : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default StackSwitcher;
