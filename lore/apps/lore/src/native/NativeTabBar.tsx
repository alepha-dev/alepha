import { HapticsProvider } from "@alepha/capacitor";
import { useSidebar } from "@alepha/ui";
import { chatUnreadAtom } from "@lore/chat/web";
import {
  currentProjectAtom,
  projectCreateMenuAtom,
  ProjectShellRegistry,
} from "@lore/core/web";
import { jobsListAtom } from "@lore/prompts/web";
import { useAlepha, useInject, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter, useRouterState } from "alepha/react/router";
import { Bot, Menu, Plus } from "lucide-react";
import { useEffect } from "react";
import { createPortal } from "react-dom";

import NativeTab from "./NativeTab.tsx";
import { useNativeTyping } from "./useNativeTyping.ts";

/**
 * The app's navigation, a thumb away (#Q5948): the places one goes to all
 * day, and Menu for the rest. Each tab does what the website's own control
 * does, through the same registry, atom or sidebar, and is there on the same
 * conditions.
 *
 * Mounted inside the project's shell, whose sidebar Menu opens, and drawn on
 * the page itself so nothing of the shell can clip it. Gone while the
 * keyboard is up.
 */
const NativeTabBar = () => {
  const { tr } = useI18n();
  const alepha = useAlepha();
  const [project] = useStore(currentProjectAtom);
  const [jobs] = useStore(jobsListAtom);
  // What Chat's own count reads.
  useStore(chatUnreadAtom);
  const shell = useInject(ProjectShellRegistry);
  const haptics = useInject(HapticsProvider);
  // Untyped: the registry names the routes.
  const router = useRouter<any>();
  const state = useRouterState();
  const sidebar = useSidebar();
  const typing = useNativeTyping();
  const shown = !!project && !typing;

  useEffect(() => {
    document.documentElement.toggleAttribute("data-tabs", shown);
    return () => document.documentElement.removeAttribute("data-tabs");
  }, [shown]);

  if (!shown) {
    return null;
  }

  const context = {
    routeName: state.name ?? "",
    params: state.params,
    get: (atom: any) => alepha.store.get(atom) as any,
  };
  const quests = shell
    .offeredNav(project, context)
    .find((entry) => entry.route === "projectQuests");
  const chat = shell
    .offeredModes(project, context)
    .find((mode) => mode.key === "chat");
  const creates = shell.createItems().some((item) => item.enabled(project));

  const go = (route: string) => () => {
    void haptics.selection();
    void router.push(route, { params: { projectSlug: project.slug } });
  };
  const open = (show: () => void) => () => {
    void haptics.impact("light");
    show();
  };

  return createPortal(
    <nav className="lore-tabs" aria-label={tr("native.tabs.label")}>
      {quests && (
        <NativeTab
          icon={quests.icon}
          label={tr(quests.labelKey)}
          active={
            quests.activeOn?.(context.routeName) ??
            context.routeName === quests.route
          }
          onPress={go(quests.route)}
        />
      )}
      {chat && (
        <NativeTab
          icon={chat.icon}
          label={tr(chat.labelKey)}
          active={chat.activeOn(context.routeName)}
          count={chat.count?.(context)}
          onPress={go(chat.landingRoute)}
        />
      )}
      {creates && (
        <button
          type="button"
          className="lore-tab lore-tab-create"
          aria-label={tr("project.menu.create")}
          onClick={open(() =>
            alepha.store.set(projectCreateMenuAtom, { open: true }),
          )}
        >
          <span>
            <Plus aria-hidden />
          </span>
        </button>
      )}
      {jobs.shown && (
        <NativeTab
          icon={Bot}
          label={tr("jobs.header.title")}
          count={jobs.inFlight}
          onPress={open(() =>
            alepha.store.set(jobsListAtom, { ...jobs, open: true }),
          )}
        />
      )}
      <NativeTab
        icon={Menu}
        label={tr("native.tabs.menu")}
        onPress={open(() => sidebar.setOpenMobile(true))}
      />
    </nav>,
    document.body,
  );
};

export default NativeTabBar;
