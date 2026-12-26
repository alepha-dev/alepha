import {
  type DataTableFilterFields,
  dataTableFilterKeys,
} from "@alepha/ui/table";
import { prioritySchema } from "@lore/core/schemas";
import {
  canInProject,
  capabilityOption,
  type currentProjectAtom,
  formatReference,
  hasCapability,
  type useProjectUsers,
} from "@lore/core/web";
import { type Infer, z } from "alepha";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import {
  CalendarCheck,
  CircleDot,
  Flag,
  Flame,
  Hourglass,
  Layers,
  MapPin,
  Rocket,
  Tag,
  UserRound,
} from "lucide-react";

import type { AreaResource } from "../../../../api/schemas/areaResourceSchema.ts";
import { QUEST_EPIC_NONE } from "../../../../api/schemas/questEpicFilter.ts";
import {
  type QuestPresets,
  questPresetQuery,
} from "../../../../api/schemas/questPresets.ts";
import { QUEST_RELEASE_NONE } from "../../../../api/schemas/questReleaseFilter.ts";
import {
  type QuestStatus,
  questStatusSchema,
} from "../../../../api/schemas/questResourceSchema.ts";
import type { ReleaseResource } from "../../../../api/schemas/releaseResourceSchema.ts";
import { assigneeFilterItems } from "../shared/assigneeFilterItems.tsx";
import { QUEST_STATUS_LABEL_KEYS } from "./quest/questChips.ts";
import { QUEST_TABLE_PRESETS, questPresetValues } from "./questTablePresets.ts";
import { useReleaseLabel } from "./releases/useReleaseLabel.ts";

export interface UseQuestTableFiltersInput {
  project?: Infer<typeof currentProjectAtom.options.schema>;
  currentAreas?: AreaResource[];
  releases?: ReleaseResource[];
  epics?: Array<{ id: number; number: number; title: string }>;
  knownTags: string[];
  users: ReturnType<typeof useProjectUsers>;
  currentUserId?: string;
  presetCounts?: QuestPresets;
}

/**
 * Builds the filter field definitions, URL seed key, and preset rail items
 * for `ProjectQuestsTable` (#Q5479).
 */
export const useQuestTableFilters = (input: UseQuestTableFiltersInput) => {
  const { tr } = useI18n();
  const releaseLabel = useReleaseLabel();
  const router = useRouter();
  const {
    project,
    currentAreas,
    releases,
    epics,
    knownTags,
    users,
    currentUserId,
    presetCounts,
  } = input;

  const areaOptions = (currentAreas ?? []).map((a) => ({
    value: a.name,
    label: a.name,
  }));

  const releaseOptions = [
    {
      value: QUEST_RELEASE_NONE,
      label: tr("board.filter.noRelease"),
    },
    ...(releases ?? []).map((r) => ({
      value: String(r.id),
      label: releaseLabel(r),
    })),
  ];

  const epicsEnabled = project
    ? capabilityOption(project, "plan", "epics")
    : false;
  const liveEnabled = project
    ? hasCapability(project, "ship") && canInProject(project, "app:read")
    : false;

  const epicOptions = [
    {
      value: QUEST_EPIC_NONE,
      label: tr("board.filter.noEpic"),
    },
    ...(epics ?? []).map((e) => ({
      value: String(e.id),
      label: `${formatReference("epic", e.number)} - ${e.title}`,
    })),
  ];

  const filterFields = {
    search: { preset: "search" },
    status: {
      schema: z.array(questStatusSchema),
      label: tr("board.filter.status"),
      icon: CircleDot,
      operators: "is",
      optionLabel: (status: QuestStatus) => tr(QUEST_STATUS_LABEL_KEYS[status]),
      control: {
        clearLabel: tr("board.filter.allStatuses"),
      },
    },
    area: {
      schema: z.array(z.string()),
      label: tr("board.filter.area"),
      icon: MapPin,
      items: areaOptions,
      hidden: areaOptions.length === 0,
      control: {
        clearLabel: tr("board.filter.allAreas"),
        searchable: true,
      },
    },
    tag: {
      schema: z.array(z.string()),
      label: tr("board.filter.tag"),
      icon: Tag,
      items: knownTags.map((tag) => ({ label: tag, value: tag })),
      hidden: knownTags.length === 0,
      operators: "any-all-none",
      control: {
        clearLabel: tr("board.filter.allTags"),
      },
    },
    release: {
      schema: z.array(z.string()),
      label: tr("board.filter.release"),
      icon: Flag,
      items: releaseOptions,
      hidden: (releases ?? []).length === 0,
      control: {
        clearLabel: tr("board.filter.allReleases"),
      },
    },
    assignee: {
      schema: z.string(),
      label: tr("board.filter.assignee"),
      icon: UserRound,
      items: assigneeFilterItems(users, currentUserId, tr),
    },
    priority: {
      schema: z.array(prioritySchema),
      label: tr("board.filter.priority"),
      icon: Flame,
      items: z.schema
        .enumOptions(prioritySchema)
        .toReversed()
        .map((value) => ({
          value,
          label: tr(`dashboard.filterValue.${value}`),
        })),
      control: {
        clearLabel: tr("board.filter.allPriorities"),
      },
    },
    stale: {
      schema: z.enum(["7", "14", "30"]),
      label: tr("board.filter.stale"),
      icon: Hourglass,
      items: ["7", "14", "30"].map((days) => ({
        value: days,
        label: tr("board.filter.days", { args: [days] }),
      })),
    },
    completed: {
      schema: z.enum(["7", "14", "30"]),
      label: tr("board.filter.completedWithin"),
      icon: CalendarCheck,
      items: ["7", "14", "30"].map((days) => ({
        value: days,
        label: tr("board.filter.days", { args: [days] }),
      })),
    },
    live: {
      schema: z.enum(["not"]),
      label: tr("board.filter.live"),
      icon: Rocket,
      items: [{ value: "not", label: tr("board.filter.live.not") }],
      hidden: !liveEnabled,
    },
    epic: {
      schema: z.array(z.string()),
      label: tr("board.filter.epic"),
      icon: Layers,
      items: epicOptions,
      hidden: !epicsEnabled,
      control: {
        clearLabel: tr("board.filter.allEpics"),
        searchable: true,
      },
    },
  } satisfies DataTableFilterFields;

  const seedKey = dataTableFilterKeys(filterFields)
    .map((key) => `${key}=${router.query[key] ?? ""}`)
    .join("&");

  const presetItems = QUEST_TABLE_PRESETS.flatMap((preset) => {
    const query = questPresetQuery(preset.key, presetCounts?.nextRelease?.id);
    if (!query) return [];
    return [
      {
        key: preset.key,
        label: tr(`quest.presets.${preset.key}`),
        hint:
          preset.key === "next" && presetCounts?.nextRelease
            ? tr("quest.presets.next.hint", {
                args: [presetCounts.nextRelease.label],
              })
            : tr(`quest.presets.${preset.key}.hint`),
        icon: preset.icon,
        group: preset.group,
        tone: preset.tone,
        count: preset.quiet ? undefined : presetCounts?.counts?.[preset.key],
        values: questPresetValues(query),
      },
    ];
  });

  return {
    filterFields,
    seedKey,
    presetItems,
    liveEnabled,
  };
};
