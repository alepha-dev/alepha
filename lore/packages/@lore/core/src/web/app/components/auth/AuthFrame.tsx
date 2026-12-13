import type { ReactNode } from "react";

export interface AuthFrameProps {
  /**
   * The `@alepha/ui` auth form, whose root fills the viewport
   * (`min-h-svh`).
   */
  children: ReactNode;
  /**
   * What sits under the form: the legal line and links (#Q5022).
   */
  footer?: ReactNode;
}

/**
 * One viewport for an auth form and what Lore puts under it.
 *
 * The form's root is `min-h-svh`, so anything rendered after it starts one
 * screen down, out of sight. The frame is that one screen instead: its first
 * child (the form) takes the room left down to its own content's height, and
 * the footer keeps its own at the bottom. On a screen too short for both, the
 * frame scrolls, since the layout clips its pages.
 */
const AuthFrame = (props: AuthFrameProps) => {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto [&>:first-child]:min-h-min [&>:first-child]:flex-1 [&>:first-child]:shrink-0">
      {props.children}
      {props.footer}
    </div>
  );
};

export default AuthFrame;
