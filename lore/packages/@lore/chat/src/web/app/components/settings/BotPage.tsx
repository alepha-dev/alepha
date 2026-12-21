import { ConfigLayout } from "@alepha/ui/shell";
import { currentProjectAtom, usePageCrumb } from "@lore/core/web";
import { useClient, useQuery, useQueryClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter, useRouterState } from "alepha/react/router";
import { useState } from "react";

import type { BotController } from "../../../../api/controllers/BotController.ts";
import type { BotResource } from "../../../../api/schemas/botResourceSchema.ts";
import BotPageForm from "./BotPageForm.tsx";

/**
 * Settings > Bots > one bot (#Q5863): its identity, engine, tools and
 * persona on a `ConfigLayout`, saved with the bar at its foot. Creating a
 * bot asks only its sprite and name (`BotCreateDialog`), then lands here.
 *
 * Every rank that opens the list opens the page; without `bot:manage` the
 * fields are read-only and nothing saves (the server checks again). A
 * built-in is reset to its defaults, once changed, and never deleted
 * (#E240); the project's own bots are deleted.
 */
const BotPage = () => {
  const { tr } = useI18n();
  const api = useClient<BotController>();
  const routerState = useRouterState();
  // This package's own pages, named at runtime.
  const router = useRouter<any>();
  const [project] = useStore(currentProjectAtom);
  const projectId = project?.id ?? 0;
  const botId = String(routerState.params.botId ?? "");
  const queries = useQueryClient();
  // Bumped by a reset, so the form starts again from the defaults.
  const [version, setVersion] = useState(0);
  const botKey = ["bot", projectId, botId];

  const list = useQuery(
    {
      key: ["bots", projectId],
      enabled: projectId > 0,
      handler: () => api.listBots({ params: { projectId } }),
    },
    [api, projectId],
  );
  const { data: bot, error } = useQuery(
    {
      key: ["bot", projectId, botId],
      enabled: projectId > 0 && !!botId,
      handler: () => api.getBot({ params: { projectId, botId } }),
      onError: () => {},
    },
    [api, projectId, botId],
  );
  usePageCrumb("projectSettingsBot", bot?.name);

  const toList = () => {
    if (!project) return;
    void router.push("projectSettingsBots", {
      params: { projectSlug: project.slug },
    });
  };

  if (!project) return null;
  if (error && !bot) {
    return (
      <ConfigLayout
        title=""
        data-testid="bot-page"
        notFound={{
          message: tr("chat.bots.page.notFound"),
          backLabel: tr("chat.bots.page.back"),
          onBack: toList,
        }}
      />
    );
  }
  if (!bot) {
    return <ConfigLayout title="" loading data-testid="bot-page" />;
  }
  return (
    <BotPageForm
      key={`${bot.id}:${version}`}
      bot={bot}
      tools={list.data?.tools ?? []}
      onBack={toList}
      onSaved={(saved) => queries.setData<BotResource>(botKey, saved)}
      onReset={(defaults) => {
        queries.setData<BotResource>(botKey, defaults);
        setVersion((it) => it + 1);
      }}
    />
  );
};

export default BotPage;
