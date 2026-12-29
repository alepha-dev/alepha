import { useAction } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import { Button } from "../core/Button.tsx";

export interface DataTableGroupMoreButtonProps {
  groupKey: string;
  /**
   * How many of the group's rows are not loaded.
   */
  missing: number;
  onLoadMore: (key: string) => void | Promise<void>;
}

/**
 * Under the rows of a group that holds fewer than its count
 * (`groupBy.onLoadMore`): reads the next ones, busy meanwhile.
 */
export const DataTableGroupMoreButton = (
  props: DataTableGroupMoreButtonProps,
) => {
  const { tr } = useI18n();
  const more = useAction<[], void>(
    {
      handler: async () => {
        await props.onLoadMore(props.groupKey);
      },
    },
    [props.onLoadMore, props.groupKey],
  );
  return (
    <Button
      variant="minimal"
      size="sm"
      loading={more.loading}
      onClick={() => void more.run()}
      data-slot="data-table-group-more"
    >
      {tr("dataTable.groupMore", {
        args: [String(props.missing)],
        default: "Show more ($1 left)",
      })}
    </Button>
  );
};
