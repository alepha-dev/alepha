import { Button, Card, CardContent } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { ArrowRightLeft, PenLine } from "lucide-react";

import type { HostResource } from "../../../../api/schemas/hostResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";

export interface BaySettingsHomeProps {
  host: HostResource;
  /**
   * Offered only to a reader whose rank lets them move it away: the move
   * takes `host:delete` here.
   */
  onMove?: () => void;
  /**
   * Offered only to a reader whose rank grants `host:update` here (#Q4677).
   */
  onRename?: () => void;
  busy: boolean;
}

/**
 * Whose host this is (#E126): its home project, whose members manage it,
 * and who added it; and, for its managers, Rename (#Q4677) and Move. A
 * provisioned server lives in that person's cloud account, which is why
 * they are named here.
 */
const BaySettingsHome = (props: BaySettingsHomeProps) => {
  const { tr } = useI18n<I18n, "en">();
  const host = props.host;

  return (
    <Card>
      <CardContent className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5 text-sm">
          <span data-testid="bay-settings-home">
            {tr("bay.settings.home", {
              args: [host.project?.title ?? tr("hosts.project.noHome")],
            })}
          </span>
          {host.creator && (
            <span
              className="text-muted-foreground text-xs"
              data-testid="bay-settings-creator"
            >
              {host.provider
                ? tr("bay.settings.provisionedBy", {
                    args: [host.creator.name],
                  })
                : tr("bay.settings.addedBy", { args: [host.creator.name] })}
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {props.onRename && (
            <Button
              variant="outlined"
              size="sm"
              disabled={props.busy}
              onClick={props.onRename}
              data-testid="bay-settings-rename"
            >
              <PenLine className="size-4" />
              {tr("bay.rename.action")}
            </Button>
          )}
          {props.onMove && (
            <Button
              variant="outlined"
              size="sm"
              disabled={props.busy}
              onClick={props.onMove}
              data-testid="bay-settings-move"
            >
              <ArrowRightLeft className="size-4" />
              {tr("bay.move.action")}
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
};

export default BaySettingsHome;
