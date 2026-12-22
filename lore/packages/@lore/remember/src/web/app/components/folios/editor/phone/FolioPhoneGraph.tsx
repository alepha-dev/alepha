import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import type { ReactElement } from "react";

import FolioGraph from "../graph/FolioGraph.tsx";
import FolioPhoneBack from "./FolioPhoneBack.tsx";
import FolioPhoneBar from "./FolioPhoneBar.tsx";

export interface FolioPhoneGraphProps {
  projectSlug: string;
}

/**
 * The project's graph on a phone (#Q5966), on a screen of its own.
 */
const FolioPhoneGraph = (props: FolioPhoneGraphProps): ReactElement => {
  const { tr } = useI18n();
  const router = useRouter();

  return (
    <div
      data-testid="folio-phone-graph"
      className="flex min-h-0 flex-1 flex-col"
    >
      <FolioPhoneBar
        leading={
          <FolioPhoneBack
            href={router.path("projectFolios", {
              params: { projectSlug: props.projectSlug },
            })}
          />
        }
      >
        <h1 className="text-[17px] font-semibold">{tr("folios.graph.open")}</h1>
      </FolioPhoneBar>
      <div className="min-h-0 flex-1">
        <FolioGraph />
      </div>
    </div>
  );
};

export default FolioPhoneGraph;
