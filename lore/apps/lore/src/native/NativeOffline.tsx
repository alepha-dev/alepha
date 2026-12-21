import { useI18n } from "alepha/react/i18n";
import type { OfflineScreenProps } from "alepha/react/router";
import { useState } from "react";

import NativeStagePage from "./NativeStagePage.tsx";

export interface NativeOfflineProps extends OfflineScreenProps {}

/**
 * Lore does not answer: the opening stays, with a way to try again.
 */
const NativeOffline = (props: NativeOfflineProps) => {
  const { tr } = useI18n();
  const [retrying, setRetrying] = useState(false);

  const retry = async () => {
    setRetrying(true);
    try {
      await props.retry();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <NativeStagePage>
      <main
        className="lore-stage-welcome"
        role="alert"
        data-alepha-offline={props.reason}
      >
        <h1>{tr("native.offline.title")}</h1>
        <div className="lore-stage-actions">
          <p>{tr("native.offline.hint")}</p>
          <button
            type="button"
            className="lore-stage-button"
            disabled={retrying}
            onClick={() => void retry()}
          >
            {tr("native.offline.retry")}
          </button>
        </div>
      </main>
    </NativeStagePage>
  );
};

export default NativeOffline;
