import {
  Alert,
  AlertDescription,
  textLinkUnderlineClassName,
} from "@alepha/ui";
import { formatReference, type PromptRules } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";

export interface ProjectPromptRulesProps {
  rules: PromptRules;
  projectSlug: string;
}

/**
 * The rules a prompt's runs and copies carry after its words (#Q6672): the
 * folio, linked, and its text as a run reads it, or the reason it cannot be
 * read, since every run is refused until it is fixed.
 */
const ProjectPromptRules = (props: ProjectPromptRulesProps) => {
  const { tr } = useI18n();
  const { rules } = props;
  return (
    <section className="border-t p-4" data-testid="prompt-page-rules">
      <h2 className="flex flex-wrap items-baseline gap-2 text-sm font-semibold">
        {tr("prompts.rules")}
        {rules.number !== undefined && (
          <Link
            href={`/${props.projectSlug}/folios/${rules.number}`}
            className={textLinkUnderlineClassName}
          >
            {[formatReference("folio", rules.number), rules.title]
              .filter(Boolean)
              .join(" ")}
          </Link>
        )}
      </h2>
      {rules.reason && (
        <Alert variant="destructive" className="mt-3">
          <AlertDescription>{rules.reason}</AlertDescription>
        </Alert>
      )}
      {rules.text && (
        <pre className="mt-3 font-mono text-xs break-words whitespace-pre-wrap">
          {rules.text}
        </pre>
      )}
    </section>
  );
};

export default ProjectPromptRules;
