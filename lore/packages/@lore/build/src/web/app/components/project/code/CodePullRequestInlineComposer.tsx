import { Button, Textarea } from "@alepha/ui";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import type { CodePullRequestController } from "../../../../../api/controllers/CodePullRequestController.ts";
import type { CodeDiffSide } from "../../../../../api/schemas/codeDiffSideSchema.ts";

export interface CodePullRequestInlineComposerProps {
  projectId: number;
  repoSlug: string;
  prNumber: number;
  path: string;
  side: CodeDiffSide;
  line: number;
  onCancel: () => void;
  onCreated: () => void;
}

/**
 * Inline diff comment composer mounted beneath a diff line (#Q5445).
 */
const CodePullRequestInlineComposer = (
  props: CodePullRequestInlineComposerProps,
) => {
  const { tr } = useI18n();
  const prApi = useClient<CodePullRequestController>();
  const [body, setBody] = useState("");

  const submit = useAction<[], void>(
    {
      handler: async () => {
        const trimmed = body.trim();
        if (!trimmed) return;
        await prApi.createCodePullRequestComment({
          params: {
            projectId: props.projectId,
            slug: props.repoSlug,
            number: props.prNumber,
          },
          body: {
            body: trimmed,
            path: props.path,
            side: props.side,
            line: props.line,
          },
        });
        setBody("");
        props.onCreated();
      },
    },
    [
      prApi,
      props.projectId,
      props.repoSlug,
      props.prNumber,
      props.path,
      props.side,
      props.line,
      body,
      props.onCreated,
    ],
  );

  return (
    <div
      className="bg-card text-foreground mx-3 my-2 flex flex-col gap-2 rounded-md border p-3 font-sans text-sm"
      data-testid="pr-inline-composer"
    >
      <div className="text-muted-foreground font-mono text-xs">
        {tr("code.pr.comment.lineRef", {
          args: [props.path, String(props.line)],
        })}
      </div>
      <Textarea
        rows={3}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        placeholder={tr("code.pr.comment.inlinePlaceholder")}
        data-testid="pr-inline-composer-input"
      />
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="minimal"
          size="sm"
          disabled={submit.loading}
          onClick={props.onCancel}
        >
          {tr("code.pr.action.cancel")}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!body.trim()}
          loading={submit.loading}
          data-testid="pr-inline-composer-submit"
          onClick={() => void submit.run()}
        >
          {tr("code.pr.overview.commentSubmit")}
        </Button>
      </div>
    </div>
  );
};

export default CodePullRequestInlineComposer;
