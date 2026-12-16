import { cn } from "@alepha/ui";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import { useI18n } from "alepha/react/i18n";

import type { MachineTool } from "../../../../machine/schemas/machineRunnersInventorySchema.ts";
import type { I18n } from "../../services/I18n.ts";

export interface MachineRunnersToolsProps {
  tools: MachineTool[];
}

/**
 * The other tools on a machine's jobs user PATH (#Q5300): one line each,
 * a status dot, its version, and its sign-in where it has one. A tool that
 * answered with an error is red, its message inline; one not found is grey,
 * whatever error Bay attached to it.
 */
const MachineRunnersTools = (props: MachineRunnersToolsProps) => {
  const { tr } = useI18n<I18n, "en">();
  return (
    <SettingsSection id="tools" title={tr("machine.runners.tools")}>
      {props.tools.map((tool) => {
        // Bay names a missing binary with an error too ("not on the jobs
        // user's PATH"): missing wins, grey, before a real error, red.
        const state =
          tool.found === false ? "missing" : tool.error ? "error" : "ok";
        return (
          <SettingsRow
            key={tool.name}
            label={
              <span className="inline-flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-2 rounded-full",
                    state === "ok"
                      ? "bg-success"
                      : state === "error"
                        ? "bg-danger"
                        : "bg-muted-foreground/40",
                  )}
                />
                {tool.name}
              </span>
            }
            description={
              state === "error" ? (
                <span className="text-danger-text">{tool.error}</span>
              ) : undefined
            }
          >
            <span
              className="text-muted-foreground font-mono text-xs"
              data-testid={`machine-tool-${tool.name}`}
              data-state={state}
            >
              {state === "missing"
                ? tr("machine.runners.notFound")
                : [
                    tool.version,
                    tool.signedIn === true
                      ? tool.account
                        ? tr("machine.runners.signedInAs", {
                            args: [tool.account],
                          })
                        : tr("machine.runners.signedIn")
                      : undefined,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
            </span>
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );
};

export default MachineRunnersTools;
