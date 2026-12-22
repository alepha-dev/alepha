import { useInject } from "alepha/react";
import {
  type ComponentType,
  type ReactNode,
  useLayoutEffect,
  useState,
} from "react";

import { ReactBootHealth } from "../services/ReactBootHealth.ts";
import {
  type ReactChunkOutcome,
  ReactChunkRecovery,
} from "../services/ReactChunkRecovery.ts";
import OfflineScreen from "./OfflineScreen.tsx";

export interface ChunkErrorViewProps {
  /**
   * The chunk load error a router boundary caught.
   */
  error: Error;

  /**
   * Shown while the fresh document is on its way. Nothing by default.
   */
  loading?: ComponentType;

  /**
   * The boundary's ordinary fallback, once reloading did not help.
   */
  fallback: () => ReactNode;
}

/**
 * What a router boundary shows for a `React.lazy` whose chunk could not be
 * loaded: the page is reloaded, as for a page's own code, or the offline
 * screen takes its place when there is no network.
 *
 * It reloads at once, without asking: the boundary has unmounted the page by
 * now, so there is nothing typed left to keep. An `<ErrorBoundary>` of the
 * app's own, closer to the lazy part, catches first and keeps the page.
 */
const ChunkErrorView = (props: ChunkErrorViewProps) => {
  const recovery = useInject(ReactChunkRecovery);
  const bootHealth = useInject(ReactBootHealth);
  const [outcome, setOutcome] = useState<ReactChunkOutcome>();

  // A layout effect: the renderer asks in the microtask after the commit
  // whether a recovery took the error (`ReactBrowserRendererProvider`).
  useLayoutEffect(() => {
    let mounted = true;
    void recovery.recover(props.error).then((result) => {
      if (mounted) {
        setOutcome(result);
      }
    });
    return () => {
      mounted = false;
    };
  }, [props.error]);

  if (outcome === "failed") {
    return props.fallback();
  }

  if (outcome === "offline") {
    const Screen = bootHealth.offlineScreen ?? OfflineScreen;
    return <Screen reason="network" retry={() => recovery.retry()} />;
  }

  const Loading = props.loading;
  return Loading ? <Loading /> : null;
};

export default ChunkErrorView;
