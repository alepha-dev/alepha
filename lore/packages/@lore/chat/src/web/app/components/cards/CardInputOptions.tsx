import { Button, cn } from "@alepha/ui";
import { CardFormat } from "@lore/core/schemas";
import { OptionLetter, RecommendedTag } from "@lore/core/web";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { useId, useState } from "react";

export interface CardInputOptionsProps {
  options: Array<{ label: string; description?: string }>;
  /**
   * The place of the option the bot recommends, none when it says none.
   */
  recommended?: number;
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
 * ones without any stay buttons on a line. Each row is called by its letter
 * (#Q6838), which a typed reply may be too.
 *
 * The one the bot recommends says so in a tag, and takes the theme's primary
 * colour in its arrow or its outline, never a fill, which read as already
 * chosen. The first option is not assumed to be it.
 */
const CardInputOptions = (props: CardInputOptionsProps) => {
  const id = useId();
  const [picked, setPicked] = useState<number>();
  const { options, loading, recommended } = props;
  const pick = (index: number) => {
    setPicked(index);
    void props.onPick(index);
  };

  if (!CardFormat.areRows(options)) {
    return (
      <div className="flex flex-wrap gap-2">
        {options.map((option, index) => (
          <Button
            // A card's options keep their place.
            key={index}
            variant="outlined"
            intent={index === recommended ? "primary" : "none"}
            className="h-auto min-h-8 max-w-full py-1 text-start whitespace-normal"
            loading={loading && picked === index}
            disabled={loading}
            // Named by its label, the tag its description, as in a row.
            aria-label={option.label}
            aria-describedby={
              index === recommended ? `${id}-recommended` : undefined
            }
            data-testid="card-input-button"
            onClick={() => pick(index)}
          >
            {option.label}
            {index === recommended && (
              <RecommendedTag id={`${id}-recommended`} />
            )}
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
            aria-describedby={
              [
                index === recommended ? `${id}-recommended` : undefined,
                option.description ? `${id}-${index}` : undefined,
              ]
                .filter(Boolean)
                .join(" ") || undefined
            }
            aria-busy={(loading && picked === index) || undefined}
            disabled={loading}
            className="group/option enabled:hover:bg-hover-weak enabled:active:bg-hover focus-visible:ring-ring/50 flex w-full cursor-pointer items-center gap-3 px-3.5 py-2.5 text-start outline-none focus-visible:ring-3 focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-50"
            data-testid="card-input-button"
            onClick={() => pick(index)}
          >
            <OptionLetter index={index} />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium">
                {option.label}
                {index === recommended && (
                  <RecommendedTag id={`${id}-recommended`} />
                )}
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
                  index === recommended
                    ? "text-primary-text"
                    : "text-muted-foreground",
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
