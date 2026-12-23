import type {
  AnalyticsTabResource,
  SaveAnalyticsTab,
} from "alepha/api/analytics";
import { useAction } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Bookmark } from "lucide-react";

import { Button } from "../../core/Button.tsx";
import { useDialog } from "../../core/useDialog.tsx";

export interface AnalyticsSaveTabProps {
  question: Omit<SaveAnalyticsTab, "name">;
  /**
   * The name offered: the question itself.
   */
  name: string;
  onSave: (tab: SaveAnalyticsTab) => Promise<AnalyticsTabResource>;
  onSaved: (tab: AnalyticsTabResource) => void;
}

/**
 * Keeps the question on screen as a tab, under a name asked first.
 */
export const AnalyticsSaveTab = (props: AnalyticsSaveTabProps) => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const title = tr("admin.analytics.saveTab", { default: "Save as tab" });
  const save = useAction<[]>(
    {
      handler: async () => {
        const name = await dialog.prompt({
          title,
          label: tr("admin.analytics.name", { default: "Name" }),
          defaultValue: props.name.slice(0, 60),
          confirmLabel: tr("admin.analytics.save", { default: "Save" }),
          validate: (value) => {
            const length = value.trim().length;
            return length > 0 && length <= 60
              ? null
              : tr("admin.analytics.nameLength", {
                  default: "Between 1 and 60 characters.",
                });
          },
        });
        if (name === null) return;
        props.onSaved(
          await props.onSave({ ...props.question, name: name.trim() }),
        );
      },
    },
    [props.question, props.name, props.onSave, props.onSaved],
  );

  return (
    <Button
      size="sm"
      variant="outlined"
      loading={save.loading}
      onClick={() => save.run()}
    >
      <Bookmark aria-hidden />
      {title}
    </Button>
  );
};
