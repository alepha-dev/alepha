import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { z } from "alepha";
import { useAction, useClient } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Link2 } from "lucide-react";
import { useState } from "react";

import type { ReleaseController } from "../../../../../api/controllers/ReleaseController.ts";
import type { ReleaseResource } from "../../../../../api/schemas/releaseResourceSchema.ts";
import { useReleaseLabel } from "./useReleaseLabel.ts";

export interface ReleaseCreateDialogProps {
  projectId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Carries the tag and nothing else. `createRelease` answers with the row
   * it inserted, which has no `progress` rollup yet (nothing is attached to
   * a release that did not exist a moment ago), so it is NOT a
   * `ReleaseResource` and a caller wanting one has to refetch.
   *
   * The tag is enough for the only thing a caller does with it besides
   * refetching: a release is addressed by tag, so this is what the header
   * menu navigates to.
   */
  onCreated: (created: { tag?: string }) => void;
  /**
   * The tag the field holds when the dialog opens, for a door where the
   * reader already picked one: the Releases row menu's "Create 0.31.0".
   * Enter commits it as it stands, and it stays editable.
   *
   * Re-applied on EVERY open, whatever the previous open left in the field,
   * and never while the dialog is open.
   */
  initialTag?: string;
  /**
   * The tag the PLACEHOLDER suggests, for a door where nobody picked
   * anything (the toolbar, the empty state, the header's create menu).
   * Falls back to the fixed `release.start.tag.placeholder` when undefined.
   *
   * Deliberately not the same thing as {@link initialTag}: a placeholder
   * answers "what comes next" without putting a value in the field that
   * anyone wanting `demo-1` would have to clear first. Computed by the
   * caller with `suggestedReleaseTag`; the dialog holds no release list.
   */
  suggestedTag?: string;
  /**
   * The release the new one is created from: the row whose menu opened the
   * dialog (#Q6851). It fills **Depends on**, which the reader can clear or
   * change before creating.
   *
   * Left out by the doors that start from no release (the toolbar, the empty
   * state, the header's create menu): the field is not drawn and the release
   * is created linked to nothing. Nothing is ever read from the tag itself.
   */
  createdFrom?: ReleaseResource;
  /**
   * The project's releases, for the choices **Depends on** offers. Read only
   * beside {@link createdFrom}.
   */
  releases?: ReleaseResource[];
}

/**
 * Starting a release, on its own surface.
 *
 * It used to be a bordered row swapped into the top of the page above the
 * list, which was the one thing in Lore that created something without
 * opening anything.
 *
 * ## One text field, and it stays one text field
 *
 * `title` is NOT NULL at the column and defaults to the tag server-side, so
 * a release called `0.28.0` reads as `0.28.0` and the form never has to ask
 * twice. A title box that silently duplicates the tag for everyone who
 * leaves it alone is worse than no title box. The checkbox under it creates
 * the release as a draft (#Q6382), off on every open. Opened from a release's
 * row, it also shows the release the new one depends on (#Q6851), because a
 * link the reader did not type has to be seen before it is written.
 *
 * ## A dialog, not a sheet, and why this is not the inconsistency it looks
 *
 * `EpicCreateSheet` next door is a 50vw drawer, and #1634 asked for one
 * widget across both pages. The two forms are not comparable: `EpicCreate`
 * carries a markdown editor, which is what the drawer's width is for, while
 * this asks for a single short string. Putting a markdown editor in a dialog
 * to match, or this one field in a half-screen drawer to match, both trade a
 * real regression for a consistency nobody can see (the two are never on
 * screen together).
 *
 * The rule that actually holds across the app is that the CONTAINER follows
 * the FORM: a one-field create gets a dialog, a form with an editor in it
 * gets a sheet.
 *
 * ## The error stays in here
 *
 * The two failures worth designing for are a tag already taken and a tag the
 * URL cannot carry, and both are fixed by editing the value that is already
 * typed. So the message is rendered under the field and the dialog stays
 * open holding it, rather than going to a toast that outlives the dialog it
 * describes and takes the typed tag with it when it closes.
 *
 * ## Seeded on the OPEN edge, during render
 *
 * ⚠️ The dialog is always mounted and its `tag` outlives a close, so a
 * `useState` initialiser would seed it once, ever: reopening from another
 * row would show the first row's tag. Each time `open` turns true, `tag`
 * becomes `initialTag ?? ""` and the error clears, which covers reopening
 * from the same row, from another row, and from the toolbar after a row.
 *
 * It happens while rendering, through the "adjust state when a prop changes"
 * pattern, and not in an effect: an effect runs after paint, so the dialog
 * would open showing the previous value for a frame. It happens on the edge
 * only, never while open, so a parent re-render cannot overwrite what the
 * reader is typing.
 */
const ReleaseCreateDialog = (props: ReleaseCreateDialogProps) => {
  const { tr } = useI18n();
  const releaseApi = useClient<ReleaseController>();
  const releaseLabel = useReleaseLabel();

  const [tag, setTag] = useState(props.open ? (props.initialTag ?? "") : "");
  const [draft, setDraft] = useState(false);
  const [error, setError] = useState<string>();

  // Counts the opens, so the "Depends on" form is a new one on each: a value
  // picked and then abandoned must not survive into the next open.
  const [opens, setOpens] = useState(0);

  const [wasOpen, setWasOpen] = useState(props.open);
  if (props.open !== wasOpen) {
    setWasOpen(props.open);
    if (props.open) {
      setTag(props.initialTag ?? "");
      setDraft(false);
      setError(undefined);
      setOpens(opens + 1);
    }
  }

  const link = useForm(
    {
      schema: z.object({ dependsOn: z.number().optional() }),
      initialValues: { dependsOn: props.createdFrom?.id },
      handler: () => {},
    },
    [opens],
  );
  const dependsOn: number | undefined = useFormValues(link).dependsOn;

  // What the edit form offers (the releases not published yet), plus the row's
  // own: a patch is created from a published release.
  const predecessors = (props.releases ?? []).filter(
    (it) => !it.releasedAt || it.id === props.createdFrom?.id,
  );

  // No reset here any more: the next open seeds the field, so clearing it
  // on close would only blank it under the closing animation.
  const close = () => {
    props.onOpenChange(false);
  };

  // A `useAction` (#E59, #Q2326) whose failure is rendered under the field
  // (`onError`), so the root `ActionErrorToaster` leaves it alone and the
  // dialog stays open holding the typed tag.
  const submitAction = useAction<[], void>(
    {
      handler: async () => {
        const trimmed = tag.trim();
        if (!trimmed) return;
        setError(undefined);
        const created = await releaseApi.createRelease({
          params: { projectId: props.projectId },
          body: {
            tag: trimmed,
            ...(props.createdFrom && dependsOn != null ? { dependsOn } : {}),
            ...(draft ? { draft: true } : {}),
          },
        });
        props.onCreated(created);
        close();
      },
      onError: (err) => setError(err.message),
    },
    [
      releaseApi,
      tag,
      draft,
      dependsOn,
      props.createdFrom,
      props.projectId,
      props.onCreated,
      props.onOpenChange,
    ],
  );
  const submitting = submitAction.loading;
  const submit = submitAction.run;

  return (
    <Dialog open={props.open} onOpenChange={(o) => !o && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tr("release.start")}</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-2">
          <Label htmlFor="release-create-tag">{tr("release.create.tag")}</Label>
          <Input
            id="release-create-tag"
            value={tag}
            className="font-mono"
            placeholder={
              props.suggestedTag ?? tr("release.start.tag.placeholder")
            }
            aria-invalid={error ? true : undefined}
            onChange={(e) => {
              setTag(e.currentTarget.value);
              // Clear on the next keystroke: the message described the tag
              // that was refused, and it stops being true the moment that
              // tag changes.
              if (error) setError(undefined);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") void submit();
            }}
            // Autofocus on the field the dialog exists to fill. A dialog
            // that opens over the page and does not take the caret makes
            // every create a click plus a click.
            // oxlint-disable-next-line jsx-a11y/no-autofocus
            autoFocus
          />
          {error ? (
            <p className="text-danger-text text-[13px]">{error}</p>
          ) : (
            <DialogDescription>
              {tr("release.create.tag.help")}
            </DialogDescription>
          )}
        </div>

        {props.createdFrom ? (
          <Control
            label={tr("release.edit.dependsOn")}
            description={tr("release.edit.dependsOnHint")}
            input={link.input.dependsOn}
            icon={Link2}
            clearable
            clearLabel={tr("release.edit.dependsOn.none")}
            items={predecessors.map((it) => ({
              value: String(it.id),
              label: releaseLabel(it),
            }))}
          />
        ) : null}

        <label className="flex items-start gap-2.5 text-sm">
          <Checkbox
            className="mt-0.5"
            checked={draft}
            onCheckedChange={(next) => setDraft(next === true)}
          />
          <span className="flex flex-col gap-0.5">
            {tr("release.create.draft")}
            <span className="text-muted-foreground text-[13px]">
              {tr("release.create.draft.help")}
            </span>
          </span>
        </label>

        <DialogFooter>
          <Button variant="minimal" onClick={close} disabled={submitting}>
            {tr("common.cancel")}
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={!tag.trim() || !releaseApi.createRelease.can()}
            loading={submitting}
          >
            {tr("release.create.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default ReleaseCreateDialog;
