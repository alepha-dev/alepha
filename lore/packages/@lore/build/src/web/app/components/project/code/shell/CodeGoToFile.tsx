import { Button, Kbd } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Search } from "lucide-react";
import { useEffect, useState } from "react";

import CodePalette from "./CodePalette.tsx";

export interface CodeGoToFileProps {
  projectId: number;
  projectSlug: string;
  branch: string;
}

/**
 * Go to file, by its button or by ⌘P (Ctrl+P) on every Code page.
 */
const CodeGoToFile = (props: CodeGoToFileProps) => {
  const { tr } = useI18n<I18n, "en">();
  const [open, setOpen] = useState(false);

  // Capture phase, as Spotlight's ⌘K: it opens from a focused field too, and
  // the browser does not print the page.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.shiftKey ||
        event.altKey ||
        event.key.toLowerCase() !== "p"
      ) {
        return;
      }
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  return (
    <>
      <Button
        size="sm"
        variant="minimal"
        className="text-muted-foreground"
        aria-label={tr("code.palette.title")}
        data-testid="code-go-to-file"
        onClick={() => setOpen(true)}
      >
        <Search />
        <span className="max-md:hidden">{tr("code.palette.title")}</span>
        <Kbd className="max-md:hidden">⌘P</Kbd>
      </Button>
      <CodePalette {...props} open={open} onOpenChange={setOpen} />
    </>
  );
};

export default CodeGoToFile;
