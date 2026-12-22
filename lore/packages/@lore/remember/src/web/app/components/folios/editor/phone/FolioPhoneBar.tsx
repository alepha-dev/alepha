import type { ReactElement, ReactNode } from "react";

export interface FolioPhoneBarProps {
  /**
   * What the bar starts with: the way back, or the project's menu.
   */
  leading: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
}

/**
 * The one bar at the top of a phone's Folios (#Q5966). `main.css` hides the
 * app's own top bar wherever this one is drawn, found by its `data-slot`.
 */
const FolioPhoneBar = (props: FolioPhoneBarProps): ReactElement => (
  <div
    data-slot="folio-phone-bar"
    className="border-border flex h-13 flex-none items-center gap-1 border-b px-2"
  >
    {props.leading}
    {props.children}
    <div className="min-w-0 flex-1" />
    {props.actions}
  </div>
);

export default FolioPhoneBar;
