import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import type { PinnedPromptsButtonProps } from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Copy, Play, SquareTerminal } from "lucide-react";
import { Fragment, useEffect } from "react";

import { promptPageAtom } from "../../atoms/promptPageAtom.ts";
import { usePromptPins } from "./usePromptPins.tsx";

/**
 * The prompts button of a pinnable page (#Q4284, #Q5582): a flat menu
 * (#Q6806), two entries per prompt the project pinned on it, Run "<prompt>"
 * and Copy "<prompt>". Run is there with the prompt's permission only, and
 * disabled with its reason when it cannot run; Copy always is. Disabled, with
 * its reason, on an item no prompt may run on (`blocked`). Absent when it has
 * nothing to offer: a page no built-in is pinned to by default (#Q4339), until
 * someone pins one there.
 *
 * It also publishes the page and its item for the spotlight, which mounts
 * outside the page.
 *
 * What fills core's pins slot (`PinnedPromptsSlot`, #E175): pages render
 * core's `PinnedPromptsButton`, which draws this.
 */
export type PromptPinsMenuProps = PinnedPromptsButtonProps;

const PromptPinsMenu = (props: PromptPinsMenuProps) => {
  const { tr } = useI18n();
  const [, setPage] = useStore(promptPageAtom);
  const pins = usePromptPins();
  const entries = pins.pinned(props.page, props.item);
  const blockedKey = props.item?.blockedPrompts
    ? Object.entries(props.item.blockedPrompts)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${v}`)
        .join(",")
    : "";
  const itemKey = props.item
    ? `${props.item.type}:${props.item.value}:${props.item.status ?? ""}:${props.item.blocked ?? ""}:${blockedKey}`
    : "";

  const publish = props.publish ?? true;
  useEffect(() => {
    if (!publish) return;
    setPage({
      page: props.page,
      ...(props.item ? { item: props.item } : {}),
    });
    return () => setPage({});
    // The item by its key: a new object each render is the same item.
  }, [props.page, itemKey, publish, setPage]);

  const size = props.size ?? "icon";

  if (entries.length === 0) return pins.dialog;

  // Nothing runs on this item, and the page says why: the button stays, so
  // its absence is not read as "no prompt here".
  if (props.blocked) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              className="inline-flex"
              data-testid="pinned-prompts-blocked"
            />
          }
        >
          <Button
            variant="minimal"
            size={size}
            aria-label={props.blocked}
            data-testid="pinned-prompts"
            disabled
          >
            <SquareTerminal className="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{props.blocked}</TooltipContent>
      </Tooltip>
    );
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="minimal"
              size={size}
              aria-label={tr("prompts.pinned.menu")}
              title={tr("prompts.pinned.menu")}
              data-testid="pinned-prompts"
            />
          }
        >
          <SquareTerminal className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent data-testid="pinned-prompts-menu">
          {entries.map((prompt, index) => (
            <Fragment key={prompt.name}>
              {index > 0 && <DropdownMenuSeparator />}
              {pins.mayRun(prompt) && (
                <DropdownMenuItem
                  disabled={!pins.canRun(prompt, props.item)}
                  onClick={() => pins.start(prompt, "run", props.item)}
                >
                  <Play />
                  {tr("prompts.pinned.runPrompt", { args: [prompt.title] })}
                  {pins.runBlocked(prompt, props.item) && (
                    <span className="text-muted-foreground ms-auto ps-3 text-xs">
                      {pins.runBlocked(prompt, props.item)}
                    </span>
                  )}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onClick={() => pins.start(prompt, "copy", props.item)}
              >
                <Copy />
                {tr("prompts.pinned.copyPrompt", { args: [prompt.title] })}
              </DropdownMenuItem>
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {pins.dialog}
    </>
  );
};

export default PromptPinsMenu;
