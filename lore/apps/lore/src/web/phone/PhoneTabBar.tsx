import { useIsMobile, useSidebar } from "@alepha/ui";
import { chatUnreadAtom } from "@lore/chat/web";
import {
  currentProjectAtom,
  projectCreateMenuAtom,
  ProjectShellRegistry,
  useRank,
} from "@lore/core/web";
import { jobsListAtom } from "@lore/prompts/web";
import { useAlepha, useInject, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter, useRouterState } from "alepha/react/router";
import { Bot, Menu, Plus } from "lucide-react";
import { createPortal } from "react-dom";

import { PhoneScroll } from "./PhoneScroll.ts";
import PhoneTab from "./PhoneTab.tsx";
import { PhoneTouch } from "./PhoneTouch.ts";
import { usePhoneTyping } from "./usePhoneTyping.ts";

/**
 * A project's navigation on a phone, a thumb away (#Q5948), in the mobile app
 * and on the website (#Q6094): the places one goes to all day, and Menu for
 * the rest. Each tab does what the desktop's own control does, through the
 * same registry, atom or sidebar, and is there on the same conditions.
 *
 * Mounted inside the project's shell, whose sidebar Menu opens, and drawn on
 * the page itself so nothing of the shell can clip it. Gone while the
 * keyboard is up.
 *
 * The width is known on the client only, so the server renders
 * `lore-tabs-room`: `phone.css` reads it to keep the bar's place, and the
 * page does not move when the bar arrives.
 */
const PhoneTabBar = () => {
  const { tr } = useI18n();
  const alepha = useAlepha();
  const [project] = useStore(currentProjectAtom);
  const [jobs] = useStore(jobsListAtom);
  // What Chat's own count reads.
  useStore(chatUnreadAtom);
  const shell = useInject(ProjectShellRegistry);
  const touch = useInject(PhoneTouch);
  const scroll = useInject(PhoneScroll);
  const { can } = useRank();
  const isMobile = useIsMobile();
  // Untyped: the registry names the routes.
  const router = useRouter<any>();
  const state = useRouterState();
  const sidebar = useSidebar();
  const typing = usePhoneTyping();

  if (!project) {
    return null;
  }

  const room = (
    <span hidden className="lore-tabs-room" data-typing={typing || undefined} />
  );
  if (!isMobile || typing) {
    return room;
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
  // What the "+" menu holds: the rows, and Invite.
  const creates =
    can("invitation:create") ||
    shell.offeredCreates(project, context).length > 0;

  const go = (route: string) => () => {
    touch.selection();
    void router.push(route, { params: { projectSlug: project.slug } });
  };
  // A tap on the tab one is in: to the top of its first page, or back to it.
  const goOrTop = (route: string) =>
    context.routeName === route
      ? () => {
          touch.selection();
          scroll.toTop();
        }
      : go(route);
  const open = (show: () => void) => () => {
    touch.open();
    show();
  };

  return (
    <>
      {room}
      {createPortal(
        <nav className="lore-tabs" aria-label={tr("phone.tabs.label")}>
          {quests && (
            <PhoneTab
              icon={quests.icon}
              label={tr(quests.labelKey)}
              active={
                quests.activeOn?.(context.routeName) ??
                context.routeName === quests.route
              }
              onPress={goOrTop(quests.route)}
            />
          )}
          {chat && (
            <PhoneTab
              icon={chat.icon}
              label={tr(chat.labelKey)}
              active={chat.activeOn(context.routeName)}
              count={chat.count?.(context)}
              onPress={goOrTop(chat.landingRoute)}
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
            <PhoneTab
              icon={Bot}
              label={tr("jobs.header.title")}
              count={jobs.inFlight}
              onPress={open(() =>
                alepha.store.set(jobsListAtom, { ...jobs, open: true }),
              )}
            />
          )}
          <PhoneTab
            icon={Menu}
            label={tr("phone.tabs.menu")}
            onPress={open(() => sidebar.setOpenMobile(true))}
          />
        </nav>,
        document.body,
      )}
    </>
  );
};

export default PhoneTabBar;
