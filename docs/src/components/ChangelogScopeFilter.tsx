import { Segmented } from "@alepha/ui";

import {
  type ChangelogScopeGroup,
  changelogScopeGroups,
} from "../config/changelogScopes.ts";

export interface ChangelogScopeFilterProps {
  /**
   * The raw `?scope=` value, or undefined for an unfiltered page.
   */
  scope: string | undefined;
  onSelect: (scope: string | undefined) => void;
}

/**
 * The six buttons above the timeline, each writing its group id into
 * `?scope=`. `All` writes nothing and clears the param.
 *
 * `?scope=` also accepts raw scope tokens that name no group, so a URL can
 * always say something the buttons cannot. When it does, a seventh button
 * appears carrying that value, so the page never filters silently.
 */
const ChangelogScopeFilter = (props: ChangelogScopeFilterProps) => {
  const active = props.scope?.trim().toLowerCase() || "all";
  const isCustom = !changelogScopeGroups.some((group) => group.id === active);
  const groups: ChangelogScopeGroup[] = isCustom
    ? [...changelogScopeGroups, { id: active, label: active }]
    : changelogScopeGroups;

  return (
    <Segmented
      className="mx-auto mt-5 h-auto! max-w-full flex-wrap font-mono"
      size="sm"
      variant="solid"
      aria-label="Filter changes by scope"
      options={groups.map((group) => ({
        value: group.id,
        label: group.label,
      }))}
      value={active}
      onChange={(value) => props.onSelect(value === "all" ? undefined : value)}
    />
  );
};

export default ChangelogScopeFilter;
