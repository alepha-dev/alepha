import { Button } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { Home as HomeIcon } from "lucide-react";

import HeaderActions from "./HeaderActions.tsx";

export type PageHeaderProps = {
  showHome?: boolean;
};

const PageHeader = (props: PageHeaderProps) => {
  const showHome = props.showHome ?? true;
  const router = useRouter();
  const { tr } = useI18n();

  return (
    <>
      {/* A band behind the two floating pieces (#Q4454): content a page
          scrolls under them blurs there instead of running into the icons.
          Its foot fades out, so on a page that does not scroll it is not a
          stripe across the background pattern; it takes no pointer, so the
          scrollbar under it still drags.

          All three are fixed, so the room the mobile app keeps under the
          status bar (`--native-top`, unset on the website) does not move
          them: each adds it to its own top (#Q6156). */}
      <div
        aria-hidden
        className="bg-background/70 pointer-events-none fixed inset-x-0 top-(--native-top,0px) z-40 h-14 mask-b-from-60% backdrop-blur-md"
        data-testid="page-header-band"
      />
      {showHome && (
        <div
          className={`fixed top-[calc(0.75rem+var(--native-top,0px))] left-3 z-50 max-md:left-1.5 ${TOUCH}`}
        >
          <Button
            href={router.path("home")}
            variant="minimal"
            size="icon"
            aria-label={tr("nav.home")}
          >
            <HomeIcon className="size-4" />
            <span className="sr-only">{tr("home.title")}</span>
          </Button>
        </div>
      )}
      <div
        className={`fixed top-[calc(0.75rem+var(--native-top,0px))] right-3 z-50 max-md:right-1.5 ${TOUCH}`}
      >
        <HeaderActions />
      </div>
    </>
  );
};

/**
 * On a phone, each icon is a 44px target, centred in the 56px band.
 */
const TOUCH =
  "max-md:top-[calc(0.375rem+var(--native-top,0px))] max-md:[&_:is(a,button)]:min-w-11 max-md:[&_:is(a,button)]:h-11";

export default PageHeader;
