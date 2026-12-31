import { Kbd, KbdGroup } from "../core/Kbd.tsx";
import { cn } from "../core/utils.ts";
import type { DataTableKeyHint } from "./useDataTableKeyboard.ts";

export interface DataTableKeyHintsProps {
  hints: DataTableKeyHint[];
  className?: string;
}

/**
 * The keys of the table's keyboard row focus, each drawn with `Kbd` before
 * what it does: "J K Move · Enter Open · X Select".
 */
export const DataTableKeyHints = (props: DataTableKeyHintsProps) => {
  return (
    <div
      data-key-hints=""
      className={cn(
        "text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs",
        props.className,
      )}
    >
      {props.hints.map((hint) => {
        return (
          <span
            key={hint.keys.join("+")}
            className="inline-flex items-center gap-1"
          >
            <KbdGroup>
              {hint.keys.map((key) => (
                // On a chrome bar the key's own muted fill would vanish.
                <Kbd key={key} className="in-[.chrome]:bg-background">
                  {key}
                </Kbd>
              ))}
            </KbdGroup>
            <span>{hint.label}</span>
          </span>
        );
      })}
    </div>
  );
};
