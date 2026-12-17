import { z } from "alepha";
import type {
  OrganizationRankController,
  OrganizationRankResource,
} from "alepha/api/organizations";
import { useClient } from "alepha/react";
import { useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import { Badge } from "../core/Badge.tsx";
import { useToast } from "../core/useToast.tsx";
import { Control } from "../form/Control.tsx";
import { rankOrder } from "./rankOrder.ts";

const rankFieldSchema = z.object({ rank: z.text() });

export interface OrganizationMemberRankPickerProps {
  organizationId: string;
  userId: string;
  rank?: string;
  ranks: OrganizationRankResource[];
  self: boolean;
  canAssign: boolean;
  onAssigned: () => void | Promise<void>;
  onBusyChange?: (busy: boolean) => void;
}

export const OrganizationMemberRankPicker = (
  props: OrganizationMemberRankPickerProps,
) => {
  const api = useClient<OrganizationRankController>();
  const toaster = useToast();
  const { tr } = useI18n();
  const current = props.rank ?? "member";
  const label =
    props.ranks.find((rank) => rank.key === current)?.name ?? current;

  const form = useForm({
    schema: rankFieldSchema,
    initialValues: { rank: current },
    submitOnChange: true,
    handler: async (values) => {
      if (values.rank === current) return;
      props.onBusyChange?.(true);
      try {
        await api.assignOrganizationRank({
          params: {
            organizationId: props.organizationId,
            userId: props.userId,
          },
          body: { key: values.rank },
        });
        await props.onAssigned();
        toaster.success(
          tr("organizations.members.rankAssigned", {
            default: "Rank updated",
          }),
        );
      } finally {
        props.onBusyChange?.(false);
      }
    },
  });
  const { loading: saving } = useFormState(form, ["loading"]);

  if (!props.canAssign) return null;

  if (props.self || current === "owner") {
    return (
      <Badge variant={current === "owner" ? "default" : "secondary"}>
        {label}
      </Badge>
    );
  }

  return (
    <Control
      select
      input={form.input.rank}
      label=""
      disabled={saving}
      triggerClassName="w-40"
      // Most powerful first, ties by name (#Q3840).
      items={rankOrder(props.ranks)
        .filter((rank) => rank.key !== "owner")
        .map((rank) => ({ value: rank.key, label: rank.name }))}
      inputProps={{
        "data-testid": "member-rank",
        "aria-label": tr("organizations.members.rank", { default: "Rank" }),
      }}
      placeholder={label}
    />
  );
};
