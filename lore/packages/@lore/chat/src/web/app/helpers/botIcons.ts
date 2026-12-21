import type { BuiltinBotTone } from "@lore/core/schemas";
import {
  Bot,
  ClipboardCheck,
  Eye,
  GitMerge,
  GitPullRequest,
  Inbox,
  ListChecks,
  type LucideIcon,
  Rocket,
  SearchCheck,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  Workflow,
  Wrench,
} from "lucide-react";

/**
 * The lucide icons a built-in bot may name (#E240), by their kebab-case
 * name, and the tiles its tone draws them on. A name not listed draws
 * `bot`: add the icon here when a module registers a bot naming a new one.
 */
export class BotIcons {
  protected static readonly icons: Record<string, LucideIcon> = {
    bot: Bot,
    "clipboard-check": ClipboardCheck,
    eye: Eye,
    "git-merge": GitMerge,
    "git-pull-request": GitPullRequest,
    inbox: Inbox,
    "list-checks": ListChecks,
    rocket: Rocket,
    "search-check": SearchCheck,
    "shield-check": ShieldCheck,
    sparkles: Sparkles,
    "square-terminal": SquareTerminal,
    workflow: Workflow,
    wrench: Wrench,
  };

  protected static readonly tones: Record<BuiltinBotTone, string> = {
    muted: "bg-muted text-foreground border-border border",
    blue: "border border-blue-500/30 bg-blue-500/15 text-blue-700 dark:text-blue-300",
    green:
      "border border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
    amber:
      "border border-amber-500/30 bg-amber-500/15 text-amber-700 dark:text-amber-300",
    violet:
      "border border-violet-500/30 bg-violet-500/15 text-violet-700 dark:text-violet-300",
    rose: "border border-rose-500/30 bg-rose-500/15 text-rose-700 dark:text-rose-300",
  };

  public static icon(name: string | undefined): LucideIcon {
    return (name && BotIcons.icons[name]) || Bot;
  }

  public static tile(tone: BuiltinBotTone | undefined): string {
    return BotIcons.tones[tone ?? "muted"];
  }
}
