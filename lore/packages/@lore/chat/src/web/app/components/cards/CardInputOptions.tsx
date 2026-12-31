import { Button, cn } from "@alepha/ui";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { useId, useState } from "react";

export interface CardInputOptionsProps {
  options: Array<{ label: string; description?: string }>;
  /**
   * An answer is being sent: nothing can be pressed.
   */
  loading: boolean;
  /**
   * One press answers, by the option's place.
   */
  onPick: (index: number) => Promise<unknown>;
}

/**
 * The options of a card one press answers (#Q6709). With a description on
 * any of them they are the rows of a list, one width, each description under
 * its label (never in a tooltip, which a phone does not show, #Q6654); short
 * ones without any stay buttons on a line.
 *
 * The first is the one the bot puts forward: it takes the theme's primary
 * colour in its arrow or its outline, never a fill, which read as already
 * chosen.
 */
const CardInputOptions = (props: CardInputOptionsProps) => {
  const id = useId();
  const [picked, setPicked] = useState<number>();
  const { options, loading } = props;
  const pick = (index: number) => {
    setPicked(index);
    void props.onPick(index);
  };

  if (!options.some((it) => it.description)) {
    return (
      <div className="flex flex-wrap gap-2">
        {options.map((option, index) => (
          <Button
            // A card's options keep their place.
            key={index}
            variant="outlined"
            intent={index === 0 ? "primary" : "none"}
            className="h-auto min-h-8 max-w-full py-1 text-start whitespace-normal"
            loading={loading && picked === index}
            disabled={loading}
            data-testid="card-input-button"
            onClick={() => pick(index)}
          >
            {option.label}
          </Button>
        ))}
      </div>
    );
  }

  return (
    <ul className="bg-background divide-y overflow-hidden rounded-lg border">
      {options.map((option, index) => (
        <li key={index}>
          <button
            type="button"
            aria-label={option.label}
            aria-describedby={option.description ? `${id}-${index}` : undefined}
            aria-busy={(loading && picked === index) || undefined}
            disabled={loading}
            className="group/option enabled:hover:bg-hover-weak enabled:active:bg-hover focus-visible:ring-ring/50 flex w-full cursor-pointer items-center gap-3 px-3.5 py-2.5 text-start outline-none focus-visible:ring-3 focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-50"
            data-testid="card-input-button"
            onClick={() => pick(index)}
          >
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-foreground text-sm font-medium">
                {option.label}
              </span>
              {option.description && (
                <span
                  id={`${id}-${index}`}
                  className="text-muted-foreground text-[13px] leading-snug"
                >
                  {option.description}
                </span>
              )}
            </span>
            {loading && picked === index ? (
              <LoaderCircle
                aria-hidden
                className="text-muted-foreground size-4 shrink-0 animate-spin"
              />
            ) : (
              <ChevronRight
                aria-hidden
                className={cn(
                  "size-4 shrink-0 transition-transform group-hover/option:translate-x-0.5",
                  index === 0 ? "text-primary-text" : "text-muted-foreground",
                )}
              />
            )}
          </button>
        </li>
      ))}
    </ul>
  );
};

export default CardInputOptions;
