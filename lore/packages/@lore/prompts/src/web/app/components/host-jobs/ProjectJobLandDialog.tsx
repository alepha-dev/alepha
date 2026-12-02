import {
  Alert,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Textarea,
} from "@alepha/ui";
import type { PullRequestState } from "@lore/core/schemas";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

export interface ProjectJobLandDialogProps {
  /**
   * The pull request to land; the dialog is open while it is set.
   */
  pullRequest?: PullRequestState;
  onClose: () => void;
  /**
   * Starts the follow-up with the member's note, answering the server's
   * refusal when there is one: the dialog then stays open and shows it.
   */
  onLand: (note: string) => Promise<string | undefined>;
  landing?: boolean;
}

/**
 * Land the PR (#Q4696): what the follow-up job will do to a job's pull
 * request still open, and an optional note it reads first ("ignore that
 * check, it is red on main too"). A refusal (no Agent host, Prompts off, a
 * follow-up already at work) is said in the dialog, which stays open.
 */
const ProjectJobLandDialog = (props: ProjectJobLandDialogProps) => {
  const { tr } = useI18n<I18n, "en">();
  const [note, setNote] = useState("");
  const [refusal, setRefusal] = useState<string>();
  const pr = props.pullRequest;

  const close = () => {
    setNote("");
    setRefusal(undefined);
    props.onClose();
  };

  return (
    <Dialog
      open={pr !== undefined}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="sm:max-w-lg" data-testid="job-land-dialog">
        <DialogHeader>
          <DialogTitle>
            {tr("jobs.land.title", { args: [String(pr?.number ?? "")] })}
          </DialogTitle>
          <DialogDescription>{tr("jobs.land.description")}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (props.landing) return;
            setRefusal(undefined);
            void props.onLand(note.trim()).then((refused) => {
              if (refused === undefined) close();
              else setRefusal(refused);
            });
          }}
        >
          <ul className="text-muted-foreground list-disc space-y-1 ps-5 text-sm">
            <li>{tr("jobs.land.step.checks")}</li>
            <li>{tr("jobs.land.step.rebase")}</li>
            <li>{tr("jobs.land.step.merge")}</li>
          </ul>
          <Textarea
            rows={3}
            maxLength={2000}
            value={note}
            placeholder={tr("jobs.land.note")}
            aria-label={tr("jobs.land.note")}
            onChange={(event) => setNote(event.currentTarget.value)}
            data-testid="job-land-note"
          />
          {refusal && (
            <Alert variant="destructive" data-testid="job-land-refusal">
              {refusal}
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="outlined" onClick={close}>
              {tr("jobs.land.close")}
            </Button>
            <Button
              type="submit"
              loading={props.landing}
              data-testid="job-land-start"
            >
              {tr("jobs.land.start")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default ProjectJobLandDialog;
