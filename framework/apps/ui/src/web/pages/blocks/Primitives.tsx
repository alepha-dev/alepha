import {
  Button,
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  PaneTabs,
  Segmented,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import { Ellipsis, Info, PanelRightClose } from "lucide-react";
import { useState } from "react";

import { Group } from "@/web/components/Group.tsx";
import { Showcase } from "@/web/components/Showcase.tsx";

/**
 * The primitives whose behaviour is LAYOUT or TIMING, which no jsdom spec can
 * see: jsdom lays nothing out and opens no popup (#F1208). `blocks.spec.ts`
 * pins both specimens here, so a change to either primitive shows up as a red
 * e2e rather than as a report.
 *
 * - The tooltip waits before it opens. `TooltipProvider` sets 600ms, where 0
 *   fired a tooltip the instant a pointer crossed a trigger.
 * - The dropdown menu is `w-auto max-w-(--available-width)`, not as wide as
 *   its trigger: a menu is not a select, and a 32px icon trigger used to wrap
 *   every label.
 * - The collapsible panel animates its height to its content's, measured by
 *   Base UI, and leaves the DOM once closed.
 */
const Primitives = () => {
  const [neutralMode, setNeutralMode] = useState("project");
  const [ghostMode, setGhostMode] = useState("chat");
  const [inspectorTab, setInspectorTab] = useState("members");

  return (
    <Showcase
      id="blocks/Primitives"
      title="Primitives"
      description="A tooltip, a dropdown menu and a collapsible, as the kit lays them out."
      center
    >
      {() => (
        <div className="grid gap-8">
          <Group title="Tooltip">
            <div className="flex items-center gap-3">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button variant="outlined" data-testid="primitives-tooltip">
                      <Info /> Hover me
                    </Button>
                  }
                />
                <TooltipContent>
                  Opens after the provider's delay
                </TooltipContent>
              </Tooltip>
            </div>
          </Group>

          <Group title="Dropdown menu">
            <div className="flex items-center gap-3">
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="outlined"
                      size="icon"
                      aria-label="More actions"
                      data-testid="primitives-menu"
                    />
                  }
                >
                  <Ellipsis />
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>Project</DropdownMenuLabel>
                    <DropdownMenuItem>Rename</DropdownMenuItem>
                    <DropdownMenuItem>
                      Export every quest and folio as a CSV archive
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive">
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </Group>

          <Group title="Collapsible">
            <Collapsible className="w-80">
              <CollapsibleTrigger chevron data-testid="primitives-collapsible">
                Try the demo
              </CollapsibleTrigger>
              <CollapsiblePanel data-testid="primitives-collapsible-panel">
                <div className="text-muted-foreground grid gap-2 pt-3 text-sm">
                  <p>
                    Sign in as one of the demo accounts, no password needed.
                  </p>
                  <div className="flex gap-2">
                    <Button variant="outlined" size="sm">
                      Viewer
                    </Button>
                    <Button variant="outlined" size="sm">
                      Admin
                    </Button>
                  </div>
                </div>
              </CollapsiblePanel>
            </Collapsible>
          </Group>

          <Group title="Segmented (neutral & ghost)">
            <div className="grid w-72 gap-3">
              <Segmented
                fullWidth
                size="sm"
                tone="neutral"
                value={neutralMode}
                onChange={setNeutralMode}
                options={[
                  { value: "project", label: "Project" },
                  { value: "chat", label: "Chat", count: "@2" },
                  {
                    value: "agents",
                    label: (
                      <span className="inline-flex items-center gap-1.5">
                        <span>Agents</span>
                        <span className="bg-success-text size-1.5 rounded-full" />
                      </span>
                    ),
                  },
                ]}
              />
              <div className="border-sidebar-border/80 bg-card/65 flex flex-col gap-1 rounded-lg border p-1 dark:bg-white/[0.03]">
                <div className="px-1.5 py-1 text-sm font-semibold">Acme</div>
                <Segmented
                  fullWidth
                  size="sm"
                  tone="neutral"
                  variant="ghost"
                  value={ghostMode}
                  onChange={setGhostMode}
                  options={[
                    { value: "project", label: "Project" },
                    { value: "chat", label: "Chat", count: 4 },
                    {
                      value: "agents",
                      label: (
                        <span className="inline-flex items-center gap-1.5">
                          <span>Agents</span>
                          <span className="bg-warning-text size-1.5 rounded-full" />
                        </span>
                      ),
                    },
                  ]}
                />
              </div>
            </div>
          </Group>

          <Group title="PaneTabs">
            <div className="border-border bg-background w-80 overflow-hidden rounded-lg border">
              <PaneTabs
                aria-label="Inspector sections"
                value={inspectorTab}
                onChange={setInspectorTab}
                tabs={[
                  { id: "members", label: "Members" },
                  { id: "touched", label: "Touched" },
                  { id: "session", label: "Session" },
                ]}
                trailing={
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="minimal"
                    aria-label="Collapse inspector"
                  >
                    <PanelRightClose className="size-3.5" />
                  </Button>
                }
              />
              <div className="text-muted-foreground px-4.75 py-3 text-xs">
                Active tab:{" "}
                <span className="text-foreground">{inspectorTab}</span>
              </div>
            </div>
          </Group>
        </div>
      )}
    </Showcase>
  );
};

export default Primitives;
