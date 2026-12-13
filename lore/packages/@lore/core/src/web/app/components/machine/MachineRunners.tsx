import { Card, CardContent } from "@alepha/ui";
import { AccountPage } from "@alepha/ui/account";
import { useI18n } from "alepha/react/i18n";

import type { I18n } from "../../services/I18n.ts";
import { inventoryPart, useMachine } from "./useMachine.ts";

/**
 * A machine's Runners tab (#Q5091): the agent CLIs its `runners` module
 * found, and the lanes it runs jobs in, as its last inventory reported
 * them. A machine with the module off reports none.
 */
const MachineRunners = () => {
  const { tr } = useI18n<I18n, "en">();
  const { machine } = useMachine();
  if (!machine) {
    return null;
  }
  const runners = inventoryPart(machine, "runners");
  const entries = runners ? Object.entries(runners) : [];
  return (
    <AccountPage variant="form" className="max-w-5xl gap-4">
      {entries.length === 0 ? (
        <p
          className="text-muted-foreground text-sm"
          data-testid="machine-runners-empty"
        >
          {tr("machine.runners.empty")}
        </p>
      ) : (
        entries.map(([key, value]) => (
          <Card key={key}>
            <CardContent className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">{key}</h3>
              <pre className="bg-background overflow-x-auto rounded-md border p-3 font-mono text-xs">
                {JSON.stringify(value, null, 2)}
              </pre>
            </CardContent>
          </Card>
        ))
      )}
    </AccountPage>
  );
};

export default MachineRunners;
