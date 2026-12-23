import { Button, CardContent } from "@alepha/ui";
import { SettingsSection } from "@alepha/ui/settings";
import type { BaseInputField } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Plus, Trash2 } from "lucide-react";

import {
  type CiDispatchInputForm,
  ciDispatchInputFormSchema,
} from "../ciPipelineFormSchema.ts";
import { CiEditorField } from "./CiEditorField.tsx";

export interface CiDispatchInputsEditorProps {
  root: BaseInputField;
  items: CiDispatchInputForm[];
}

/**
 * The inputs a manual run asks for (#Q6208): `LORE_INPUT_<NAME>` in its steps.
 */
export const CiDispatchInputsEditor = (props: CiDispatchInputsEditorProps) => {
  const { tr } = useI18n();
  const { root, items } = props;
  return (
    <SettingsSection title={tr("code.ci.editor.inputs")} className="mt-3">
      {items.map((item, index) => {
        const field = {
          root,
          at: [index],
          schema: ciDispatchInputFormSchema,
        };
        const values =
          item.type === "boolean"
            ? ["true", "false"]
            : item.type === "choice"
              ? (item.options ?? [])
              : undefined;
        return (
          <CardContent
            // An index: a row has no other identity, and its fields read the
            // value at their path.
            key={index}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-4 py-3"
          >
            <div className="grid gap-3 sm:grid-cols-6">
              <div className="sm:col-span-2">
                <CiEditorField
                  {...field}
                  name="name"
                  label={tr("code.ci.editor.name")}
                  placeholder="version"
                  inputProps={{ className: "font-mono" }}
                />
              </div>
              <div className="sm:col-span-2">
                <CiEditorField
                  {...field}
                  name="type"
                  label={tr("code.ci.editor.inputType")}
                  items={[
                    {
                      value: "string",
                      label: tr("code.ci.editor.inputType.string"),
                    },
                    {
                      value: "boolean",
                      label: tr("code.ci.editor.inputType.boolean"),
                    },
                    {
                      value: "choice",
                      label: tr("code.ci.editor.inputType.choice"),
                    },
                  ]}
                />
              </div>
              <div className="sm:col-span-2">
                <CiEditorField
                  // A list for one type, a text for another: not one control.
                  key={values ? "pick" : "text"}
                  {...field}
                  name="default"
                  text
                  label={tr("code.ci.editor.inputDefault")}
                  {...(values ? { items: values, clearable: true } : {})}
                />
              </div>
              {item.type === "choice" && (
                <div className="sm:col-span-6">
                  <CiEditorField
                    {...field}
                    name="options"
                    label={tr("code.ci.editor.inputOptions")}
                    createNewEntry
                  />
                </div>
              )}
              <div className="sm:col-span-5">
                <CiEditorField
                  {...field}
                  name="description"
                  text
                  label={tr("code.ci.editor.inputDescription")}
                />
              </div>
              <CiEditorField
                {...field}
                name="required"
                switch
                label={tr("code.ci.editor.inputRequired")}
              />
            </div>
            <Button
              type="button"
              variant="minimal"
              size="icon-sm"
              aria-label={`${tr("code.ci.editor.delete")} ${item.name}`}
              onClick={() => root.set(items.filter((_, it) => it !== index))}
            >
              <Trash2 />
            </Button>
          </CardContent>
        );
      })}
      <CardContent className="px-3 py-2">
        <Button
          type="button"
          variant="minimal"
          size="sm"
          onClick={() => root.set([...items, { name: "", type: "string" }])}
        >
          <Plus />
          {tr("code.ci.editor.addInput")}
        </Button>
      </CardContent>
    </SettingsSection>
  );
};
