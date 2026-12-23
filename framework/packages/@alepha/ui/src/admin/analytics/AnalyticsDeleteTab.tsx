import type { AnalyticsTabResource } from "alepha/api/analytics";
import { useAction } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Trash2 } from "lucide-react";

import { Button } from "../../core/Button.tsx";
import { useDialog } from "../../core/useDialog.tsx";

export interface AnalyticsDeleteTabProps {
  tab: AnalyticsTabResource;
  onDelete: (id: string) => Promise<unknown>;
  onDeleted: () => void;
}

/**
 * Deletes a saved tab, for everyone, once confirmed.
 */
export const AnalyticsDeleteTab = (props: AnalyticsDeleteTabProps) => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const { onDelete, onDeleted, tab } = props;
  const title = tr("admin.analytics.deleteTab", { default: "Delete tab" });
  const remove = useAction<[]>(
    {
      handler: async () => {
        const ok = await dialog.confirm({
          title,
          description: tr("admin.analytics.deleteTabConfirm", {
            default: 'Delete "$1" for everyone?',
            args: [tab.name],
          }),
          confirmLabel: title,
          destructive: true,
        });
        if (!ok) return;
        await onDelete(tab.id);
        onDeleted();
      },
    },
    [tab, onDelete, onDeleted],
  );

  return (
    <Button
      size="sm"
      variant="minimal"
      loading={remove.loading}
      onClick={() => remove.run()}
    >
      <Trash2 aria-hidden />
      {title}
    </Button>
  );
};
