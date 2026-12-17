import { Badge, CardContent } from "@alepha/ui";
import { SettingsSection } from "@alepha/ui/settings";
import type { ProjectController } from "@lore/core/api";
import type { PaletteColor } from "@lore/core/schemas";
import {
  currentProjectAtom,
  setCurrentProject,
  type I18n,
} from "@lore/core/web";
import {
  useAction,
  useAlepha,
  useClient,
  useQuery,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { QuestController } from "../../../../../api/controllers/QuestController.ts";
import { tagTone } from "../../shared/areaColor.ts";

/**
 * The palette, in the order the swatch row offers it. `undefined` is the
 * first entry: clearing a tag's colour has to be as reachable as setting
 * one, and it is what "no opinion" looks like on the board.
 */
const CHOICES: Array<PaletteColor | undefined> = [
  undefined,
  "slate",
  "blue",
  "green",
  "amber",
  "red",
  "violet",
  "cyan",
  "pink",
];

/**
 * Assigns a palette colour to each quest tag the project uses.
 *
 * The tag list comes from `listQuestTags` — the same endpoint the board's
 * tag filter reads — because tags have no table of their own: they are a
 * denormalized `string[]` on `quests`, so the only way to know which exist
 * is to ask what is in use. A tag that stops being used keeps its entry in
 * `project.tagColors` and simply stops being offered here; the entry is
 * inert rather than wrong, and returns with the tag.
 */
const ProjectSettingsTagColors = () => {
  const { tr } = useI18n<I18n, "en">();
  const alepha = useAlepha();
  const projectApi = useClient<ProjectController>();
  const questApi = useClient<QuestController>();
  const [project] = useStore(currentProjectAtom);
  // Quiet on purpose: with no tags the section says so, which is the same
  // thing a failed read leaves the reader able to do.
  const tags =
    useQuery(
      {
        enabled: !!project?.id,
        handler: () =>
          questApi.listQuestTags({
            query: { projectId: project?.id as number },
          }),
        onError: () => {},
      },
      [questApi, project?.id],
    ).data ?? [];

  const colors = project?.tagColors ?? {};

  const setColor = useAction<
    [tag: string, color: PaletteColor | undefined],
    void
  >(
    {
      handler: async (_ctx, tag, color) => {
        if (!project) return;
        // The whole map goes over the wire, not a patch: deleting a key is how
        // a colour is cleared, and a merge on the server has no way to express
        // that without inventing a "none" token.
        const next: Record<string, PaletteColor> = { ...colors };
        if (color) {
          next[tag] = color;
        } else {
          delete next[tag];
        }
        const updated = await projectApi.updateProjectById({
          params: { id: project.id },
          body: { tagColors: next },
        });
        setCurrentProject(alepha, updated);
      },
    },
    [projectApi, alepha, project, colors],
  );

  if (!project) return null;

  return (
    <SettingsSection
      id="tags"
      title={tr("project.settings.kanban.tagColors.title")}
      description={tr("project.settings.kanban.tagColors.description")}
    >
      <CardContent className="px-4 py-4">
        {tags.length === 0 ? (
          <span className="text-muted-foreground text-xs">
            {tr("project.settings.kanban.tagColors.empty")}
          </span>
        ) : (
          <div
            data-testid="settings-tags-scroll"
            className="flex max-h-72 flex-col gap-2 overflow-y-auto"
          >
            {tags.map((tag) => (
              <div
                key={tag}
                data-testid="tag-color-row"
                data-tag={tag}
                className="flex flex-wrap items-center gap-2"
              >
                <span className="w-28 shrink-0">
                  <Badge
                    variant="tint"
                    tone={tagTone(colors[tag])}
                    className="max-w-full truncate"
                  >
                    {tag}
                  </Badge>
                </span>
                <div className="flex flex-wrap items-center gap-1">
                  {CHOICES.map((choice) => (
                    <button
                      key={choice ?? "none"}
                      type="button"
                      // Every row's swatches wait while any colour saves: the
                      // key that held only the busy row over one action would
                      // leave the others enabled, and `run()` would drop
                      // their clicks (#E59 rule 10).
                      disabled={
                        setColor.loading || !projectApi.updateProjectById.can()
                      }
                      aria-label={choice ?? tr("common.none")}
                      aria-pressed={colors[tag] === choice}
                      data-color={choice ?? "none"}
                      onClick={() => void setColor.run(tag, choice)}
                      className={`size-5 rounded-full border transition-transform ${
                        colors[tag] === choice
                          ? "border-foreground scale-110"
                          : "border-border"
                      } ${choice ? SWATCH_CLASS[choice] : "bg-muted text-muted-foreground"}`}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </SettingsSection>
  );
};

/**
 * The swatch fill, one literal per token — Tailwind scans source text, so a
 * computed `bg-${token}-400` compiles to nothing.
 */
const SWATCH_CLASS: Record<PaletteColor, string> = {
  slate: "bg-slate-400",
  blue: "bg-blue-400",
  green: "bg-emerald-400",
  amber: "bg-amber-400",
  red: "bg-red-400",
  violet: "bg-violet-400",
  cyan: "bg-cyan-400",
  pink: "bg-pink-400",
};

export default ProjectSettingsTagColors;
