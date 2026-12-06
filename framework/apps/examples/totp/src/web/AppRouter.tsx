import { useAuth } from "alepha/react/auth";
import { $serviceWorker } from "alepha/react/offline";
import { $page } from "alepha/react/router";
import { $secure } from "alepha/security";

import { Layout } from "./Layout.tsx";

/**
 * A page for the signed-in user only, whose loader calls no API: with the
 * network gone, it still opens for the user who opened it last.
 */
const Notes = () => {
  const auth = useAuth();
  return (
    <section className="flex flex-col gap-2">
      <h1 className="text-2xl font-semibold tracking-tight">Notes</h1>
      <p data-testid="notes-owner">
        Signed in as {auth.user?.username ?? auth.user?.name}
      </p>
    </section>
  );
};

/**
 * Every route in the demo: one page of its own.
 *
 * `AuthRouter` and `AdminRouter` are registered as services in `./index.ts`
 * and mount themselves at the root (`/auth/*` and `/admin`), so they are
 * absent here. The account is a dialog over the page (`AccountDialog`),
 * drawn by this layout's `DialogProvider`.
 *
 * `$serviceWorker` makes the app reopen with no network, its signed-in user
 * kept: `/notes` is the page that shows it.
 */
export class AppRouter {
  offline = $serviceWorker();

  layout = $page({
    component: Layout,
    children: (): any[] => [this.home, this.notes],
  });

  home = $page({
    path: "/",
    head: {
      title: "Two-factor authentication · Alepha example",
      description:
        "A deployed example of TOTP two-factor authentication on an Alepha realm.",
    },
    lazy: () => import("./pages/Home.tsx"),
  });

  notes = $page({
    path: "/notes",
    head: { title: "Notes · Alepha example" },
    use: [$secure()],
    component: Notes,
  });
}
