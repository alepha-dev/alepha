import * as React from "react";

void React;

import { BrandIcon, hasBrandIcon } from "../core/BrandIcon.tsx";
import { Button } from "../core/Button.tsx";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../core/Tooltip.tsx";
import { cn } from "../core/utils.ts";
import { PROVIDER_LABELS } from "./providerLabels.ts";

export interface AuthProviderButtonsProps {
  /**
   * The realm's external sign-in methods, in the order they show.
   */
  methods: Array<{ name: string }>;
  /**
   * The full sentence of a button ("Continue with Google"): its text when it
   * has the room, its accessible name and tooltip otherwise.
   */
  label: (provider: string) => string;
  /**
   * Start the sign-in with this provider.
   */
  onPick: (name: string) => void;
}

/**
 * The external providers of the sign-in and register pages, on one line:
 * one provider says "Continue with Google", two sit side by side with their
 * logo and name, three or more show their logo alone.
 *
 * A provider the kit has no logo for draws a globe, which tells nobody which
 * one it is: three or more with one of those keep the full sentences, one
 * under the other.
 */
export const AuthProviderButtons = (props: AuthProviderButtonsProps) => {
  const count = props.methods.length;
  if (count === 0) {
    return null;
  }

  const iconOnly =
    count > 2 && props.methods.every((method) => hasBrandIcon(method.name));
  const stacked = count > 2 && !iconOnly;

  return (
    <TooltipProvider>
      <div
        data-slot="auth-providers"
        className={cn("flex gap-2", stacked && "flex-col")}
      >
        {props.methods.map((method) => {
          const name =
            PROVIDER_LABELS[method.name] ??
            method.name.charAt(0).toUpperCase() + method.name.slice(1);
          const label = props.label(name);
          const button = (
            <Button
              key={method.name}
              type="button"
              variant="outlined"
              className={stacked ? undefined : "min-w-0 flex-1"}
              aria-label={label}
              onClick={() => props.onPick(method.name)}
            >
              <BrandIcon provider={method.name} aria-hidden />
              {!iconOnly && (
                <span className="truncate">{count === 2 ? name : label}</span>
              )}
            </Button>
          );
          if (!iconOnly) {
            return button;
          }
          return (
            <Tooltip key={method.name}>
              {/* Its own slot would hide the button from `AuthFormColumn`,
                  which sizes buttons for a thumb by theirs. */}
              <TooltipTrigger data-slot="button" render={button} />
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          );
        })}
      </div>
    </TooltipProvider>
  );
};
