import type { PromptResource } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";
import { FolderGit2, GitBranch, Play, SlidersHorizontal } from "lucide-react";

export interface JobPromptLauncherCardProps {
  prompt: PromptResource;
  onSelect: (prompt: PromptResource) => void;
}

/**
 * Equal-height selectable card for a runnable prompt in `JobPromptLauncher`
 * (#Q5655). Fills its grid cell (`h-full`) so 1-line and 2-line descriptions
 * align across rows, with subtle source-mode and input-count metadata cues.
 */
const JobPromptLauncherCard = (props: JobPromptLauncherCardProps) => {
  const { tr } = useI18n();
  const prompt = props.prompt;
  const argCount = prompt.args.length;
  const hasSourceMeta = prompt.source === "write" || prompt.source === "read";
  const hasMeta = hasSourceMeta || argCount > 0;

  return (
    <li className="flex">
      <button
        type="button"
        data-testid={`job-prompt-option-${prompt.name}`}
        onClick={() => props.onSelect(prompt)}
        className="bg-card hover:bg-hover-weak hover:border-foreground/20 focus-visible:ring-ring border-border group flex h-full w-full flex-col justify-between gap-3 rounded-xl border p-4 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none"
      >
        <div className="flex w-full items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="truncate text-sm leading-snug font-medium">
              {prompt.title}
            </div>
            {prompt.description && (
              <p className="text-muted-foreground line-clamp-2 text-xs leading-relaxed">
                {prompt.description}
              </p>
            )}
          </div>
          <span
            aria-hidden="true"
            className="bg-hover-weak text-muted-foreground group-hover:bg-primary/10 group-hover:text-primary mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg transition-colors"
          >
            <Play className="size-3.5" />
          </span>
        </div>

        {hasMeta && (
          <div className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-[11px]">
            {prompt.source === "write" && (
              <span
                data-testid={`job-prompt-meta-source-${prompt.name}`}
                className="border-border/70 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5"
              >
                <GitBranch className="size-3 shrink-0" aria-hidden="true" />
                {tr("assistant.job.meta.write")}
              </span>
            )}
            {prompt.source === "read" && (
              <span
                data-testid={`job-prompt-meta-source-${prompt.name}`}
                className="border-border/70 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5"
              >
                <FolderGit2 className="size-3 shrink-0" aria-hidden="true" />
                {tr("assistant.job.meta.read")}
              </span>
            )}
            {argCount > 0 && (
              <span
                data-testid={`job-prompt-meta-args-${prompt.name}`}
                className="border-border/70 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5"
              >
                <SlidersHorizontal
                  className="size-3 shrink-0"
                  aria-hidden="true"
                />
                {argCount === 1
                  ? tr("assistant.job.meta.inputOne")
                  : tr("assistant.job.meta.inputMany", {
                      args: [String(argCount)],
                    })}
              </span>
            )}
          </div>
        )}
      </button>
    </li>
  );
};

export default JobPromptLauncherCard;
