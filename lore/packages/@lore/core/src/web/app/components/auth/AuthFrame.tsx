import type { ReactNode } from "react";

import LorePicture from "../shared/LorePicture.tsx";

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
 *
 * Behind both, a landscape lies along the bottom of the screen. It stays put
 * while the frame scrolls, and it is faint, because the legal links are read
 * over it.
 */
const AuthFrame = (props: AuthFrameProps) => {
  return (
    <div className="relative isolate flex min-h-0 flex-1 flex-col">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 overflow-hidden opacity-50"
      >
        <LorePicture
          name="shore"
          className="absolute bottom-0 left-1/2 w-full max-w-none min-w-[48rem] -translate-x-1/2 translate-y-[13%]"
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto [&>:first-child]:min-h-min [&>:first-child]:flex-1 [&>:first-child]:shrink-0">
        {props.children}
        {props.footer}
      </div>
    </div>
  );
};

export default AuthFrame;
