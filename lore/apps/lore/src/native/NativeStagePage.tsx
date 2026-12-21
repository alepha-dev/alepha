import { useInject } from "alepha/react";
import { type ReactNode, useCallback, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { NativeStage } from "./NativeStage.ts";

export interface NativeStagePageProps {
  children: ReactNode;
}

/**
 * A page drawn on the app's opening, beside the companion: the stage stays up
 * for as long as it is mounted.
 */
const NativeStagePage = (props: NativeStagePageProps) => {
  const stage = useInject(NativeStage);
  // Claiming puts the stage back up when it had left: React reads the slot
  // again right after.
  const claim = useCallback(() => stage.claim(), [stage]);
  const slot = useSyncExternalStore(claim, () => stage.slot);

  return slot ? createPortal(props.children, slot) : null;
};

export default NativeStagePage;
