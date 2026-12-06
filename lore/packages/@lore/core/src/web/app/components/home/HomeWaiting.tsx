import { useI18n } from "alepha/react/i18n";

import type { I18n } from "../../services/I18n.ts";
import LoreEmptyState from "../shared/LoreEmptyState.tsx";
import HomeWelcomeHeader from "./HomeWelcomeHeader.tsx";

/**
 * Home for a guest with no project yet (#Q4776): a guest creates none
 * (#Q4775), so there is nothing to start, only an invitation to wait for.
 * Said by the companion, asleep: nothing yet. The create page shows it too,
 * to a guest who lands on its URL.
 *
 * Once a project invites them, Home is their board, as for anyone.
 */
const HomeWaiting = () => {
  const { tr } = useI18n<I18n, "en">();

  return (
    <div className="flex h-svh flex-col" data-testid={HomeWaiting.TEST_ID}>
      <HomeWelcomeHeader />
      <main className="lore-page-dots bg-background flex min-h-0 flex-1 flex-col">
        <LoreEmptyState
          mood="asleep"
          title={tr("home.waiting.title")}
          description={tr("home.waiting.description")}
        />
      </main>
    </div>
  );
};

HomeWaiting.TEST_ID = "home-waiting";

export default HomeWaiting;
