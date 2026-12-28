import { Button } from "@alepha/ui";
import { SettingsRow } from "@alepha/ui/settings";
import { useRank } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { ArrowRightLeft } from "lucide-react";
import { useState } from "react";

import AppMoveDialog from "./AppMoveDialog.tsx";

export interface AppSettingsMoveProps {
  projectId: number;
  app: string;
}

/**
 * Give the app, with all its copies, to another project (#Q6238).
 */
const AppSettingsMove = (props: AppSettingsMoveProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const [open, setOpen] = useState(false);
  const allowed =
    can("app:manage") && can("sigil:manage") && can("deploy:manage");

  return (
    <SettingsRow
      label={tr("app.settings.move.title")}
      description={tr("app.settings.move.description")}
    >
      <Button
        variant="outlined"
        disabled={!allowed}
        title={allowed ? undefined : tr("app.settings.notAllowed")}
        onClick={() => setOpen(true)}
        data-testid="app-move"
      >
        <ArrowRightLeft />
        {tr("app.settings.move.action")}
      </Button>
      {open && (
        <AppMoveDialog
          projectId={props.projectId}
          app={props.app}
          onClose={() => setOpen(false)}
        />
      )}
    </SettingsRow>
  );
};

export default AppSettingsMove;
