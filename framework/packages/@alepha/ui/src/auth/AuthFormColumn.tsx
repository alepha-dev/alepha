import type { ReactNode } from "react";

import { cn } from "../core/utils.ts";

export interface AuthFormColumnProps {
  children: ReactNode;
}

/**
 * The column every auth screen is laid out in: the logo, the card, and what
 * sits under it.
 *
 * On a phone (below `md`) it sizes the controls inside for a thumb: 48px
 * fields and buttons, a code box a finger can hit, and a 44px button inside a
 * field (show the password). From `md` up the
 * kit's own sizes stand. Set here once, on the slots, so a screen writes its
 * form as any other and a new auth screen gets the same targets.
 */
export const AuthFormColumn = (props: AuthFormColumnProps) => (
  <div
    className={cn(
      "flex w-full max-w-sm flex-col items-center gap-4",
      "max-md:[&_[data-slot=button]]:h-12 max-md:[&_[data-slot=button]]:px-4 max-md:[&_[data-slot=button]]:text-base",
      "max-md:[&_[data-slot=input-group]]:h-12 max-md:[&_[data-slot=input]]:h-12",
      "max-md:[&_input~[data-slot=button]]:size-11 max-md:[&_input~[data-slot=button]]:px-0",
      "max-md:[&_[data-slot=input-otp-slot]]:h-12 max-md:[&_[data-slot=input-otp-slot]]:w-[min(2.75rem,11vw)] max-md:[&_[data-slot=input-otp-slot]]:text-lg",
    )}
  >
    {props.children}
  </div>
);
