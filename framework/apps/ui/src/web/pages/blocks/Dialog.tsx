import {
  Badge,
  Button,
  ChoiceDialog,
  SecretReveal,
  SecretRevealDialog,
  useDialog,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { z } from "alepha";
import { useForm, useFormValues } from "alepha/react/form";
import { Plus, Share2 } from "lucide-react";
import { useState } from "react";

import { Showcase } from "@/web/components/Showcase.tsx";

const EXISTING_RESOURCES = [
  {
    value: "edge-eu-1",
    label: "edge-eu-1 — Paris production",
    description: "Platform · 8 vCPU · 16 GB · linux/x64",
    tag: "Online",
  },
  {
    value: "worker-us-2",
    label: "worker-us-2 — Build runner",
    description: "Core · 4 vCPU · 8 GB · linux/arm64",
    tag: "Offline",
  },
];

const createResourceSchema = z.object({
  name: z.string().optional(),
});

const pickExistingSchema = z.object({
  resource: z.string().optional(),
});

/**
 * `useDialog` replaces `window.confirm` / `alert` / `prompt`, which are banned
 * here: they block the event loop, cannot be styled, and do not exist during
 * SSR. Each call returns a promise, so the calling code still reads top to
 * bottom.
 */
/*
 * `clearable: false` on the four texts: a dialog always has them, so an empty
 * knob is not a state worth a button. They are optional only because
 * `.default()` makes them so, which is what put a (x) on each.
 */
const KNOBS = z.object({
  title: z
    .string()
    .default("Delete project")
    .meta({ title: "Title", $control: { clearable: false } }),
  description: z
    .string()
    .default("This permanently removes the project and its history.")
    .meta({ title: "Description", $control: { clearable: false } }),
  confirmLabel: z
    .string()
    .default("Delete")
    .meta({ title: "Confirm label", $control: { clearable: false } }),
  cancelLabel: z
    .string()
    .default("Cancel")
    .meta({ title: "Cancel label", $control: { clearable: false } }),
  destructive: z.boolean().default(true).meta({ title: "Destructive" }),
});

const Dialog = () => {
  const dialog = useDialog();
  const [answer, setAnswer] = useState("nothing yet");
  const [inlineSecret, setInlineSecret] = useState<string | null>(null);
  const [dialogSecret, setDialogSecret] = useState<string | null>(null);
  const [choiceOpen, setChoiceOpen] = useState(false);
  const createForm = useForm({
    schema: createResourceSchema,
    initialValues: { name: "" },
    handler: () => {},
  });
  const createValues = useFormValues(createForm);
  const pickForm = useForm({
    schema: pickExistingSchema,
    initialValues: { resource: EXISTING_RESOURCES[0].value },
    handler: () => {},
  });
  const pickValues = useFormValues(pickForm);

  return (
    <Showcase
      id="blocks/Dialog"
      title="Dialog"
      description="Blocking questions, as promises."
      schema={KNOBS}
      initialValues={{
        title: "Delete project",
        description: "This permanently removes the project and its history.",
        confirmLabel: "Delete",
        cancelLabel: "Cancel",
        destructive: true,
      }}
      center
    >
      {(v) => (
        <div className="flex flex-col items-center gap-4">
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Button
              intent={v.destructive ? "danger" : "primary"}
              onClick={async () => {
                const ok = await dialog.confirm({
                  title: v.title,
                  description: v.description || undefined,
                  confirmLabel: v.confirmLabel,
                  cancelLabel: v.cancelLabel,
                  destructive: v.destructive,
                });
                setAnswer(ok ? "confirmed" : "cancelled");
              }}
            >
              confirm
            </Button>

            <Button
              variant="solid"
              intent="none"
              onClick={async () => {
                await dialog.alert({
                  title: v.title,
                  description: v.description || undefined,
                });
                setAnswer("acknowledged");
              }}
            >
              alert
            </Button>

            <Button
              variant="outlined"
              onClick={async () => {
                const value = await dialog.prompt({
                  title: v.title,
                  description: v.description || undefined,
                });
                setAnswer(value === null ? "cancelled" : `entered "${value}"`);
              }}
            >
              prompt
            </Button>
          </div>

          <p className="text-muted-foreground text-sm">
            Resolved with: <code className="font-mono">{answer}</code>
          </p>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-4">
            <Button
              variant="outlined"
              onClick={() => setInlineSecret("sk_example_inline_1234567890")}
            >
              SecretReveal (inline)
            </Button>
            <Button
              variant="outlined"
              onClick={() => setDialogSecret("whsec_example_modal_1234567890")}
            >
              SecretRevealDialog (modal)
            </Button>
            <Button
              variant="outlined"
              onClick={() => {
                createForm.reset();
                setChoiceOpen(true);
              }}
            >
              ChoiceDialog (2-choice)
            </Button>
          </div>

          {inlineSecret ? (
            <div className="w-full max-w-md">
              <SecretReveal
                secret={inlineSecret}
                title="Copy this token now: it will not be shown again."
                copiedMessage="Copied to clipboard"
                onDismiss={() => setInlineSecret(null)}
              />
            </div>
          ) : null}

          <SecretRevealDialog
            secret={dialogSecret}
            dismissible={false}
            title="Signing secret"
            description="Copy this secret now: it will not be shown again."
            doneLabel="I have copied it"
            onClose={() => setDialogSecret(null)}
          />

          <ChoiceDialog
            open={choiceOpen}
            onOpenChange={setChoiceOpen}
            title="Add a resource"
            description="Create a fresh resource or reuse one from another workspace."
            onConfirm={(choice) => {
              setAnswer(
                choice === "create"
                  ? `created "${(createValues.name ?? "").trim()}"`
                  : `selected "${pickValues.resource ?? ""}"`,
              );
              setChoiceOpen(false);
            }}
            choices={[
              {
                value: "create",
                title: "Create new",
                description: "Register a new resource by slug.",
                icon: <Plus className="size-4" />,
                confirmLabel: "Create",
                confirmDisabled: !(createValues.name ?? "").trim(),
                content: (
                  <Control
                    input={createForm.input.name}
                    label="Name"
                    placeholder="edge-eu-2"
                  />
                ),
              },
              {
                value: "existing",
                title: "Pick existing",
                description: "Attach a resource you already manage.",
                icon: <Share2 className="size-4" />,
                badge: (
                  <Badge variant="secondary">{EXISTING_RESOURCES.length}</Badge>
                ),
                confirmLabel: "Attach",
                confirmDisabled: !pickValues.resource,
                content: (
                  <Control
                    input={pickForm.input.resource}
                    label="Resource"
                    select
                    items={EXISTING_RESOURCES}
                  />
                ),
              },
            ]}
          />
        </div>
      )}
    </Showcase>
  );
};

export default Dialog;
