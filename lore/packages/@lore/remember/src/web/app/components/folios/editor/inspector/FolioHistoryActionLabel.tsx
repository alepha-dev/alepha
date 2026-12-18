import { useI18n } from "alepha/react/i18n";

import type { FolioRevision } from "../../../../../../api/entities/folioRevisions.ts";

export interface FolioHistoryActionLabelProps {
  action: FolioRevision["action"];
}

const FolioHistoryActionLabel = (props: FolioHistoryActionLabelProps) => {
  const { tr } = useI18n();
  switch (props.action) {
    case "create":
      return <>{tr("folios.history.action.create")}</>;
    case "edit":
      return <>{tr("folios.history.action.edit")}</>;
    case "rename":
      return <>{tr("folios.history.action.rename")}</>;
    case "revert":
      return <>{tr("folios.history.action.revert")}</>;
  }
};

export default FolioHistoryActionLabel;
