import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Bot } from "lucide-react";

export interface BotMarkProps {
  className?: string;
}

/**
 * What says an author is an agent (#Q4511): a small muted robot beside the
 * name, quieter than the name and the time, where a violet "agent" pill
 * used to be. Named "Agent" for a screen reader and on hover.
 */
const BotMark = (props: BotMarkProps) => {
  const { tr } = useI18n();
  const label = tr("chat.bot.tag");
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-testid="bot-mark"
      className={cn(
        "text-muted-foreground inline-flex shrink-0 self-center",
        props.className,
      )}
    >
      <Bot className="size-3.5" aria-hidden />
    </span>
  );
};

export default BotMark;
