import { Button, Popover, PopoverContent, PopoverTrigger } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Download, Terminal } from "lucide-react";

import CodeCloneBox from "../CodeCloneBox.tsx";
import { codeArchiveHref } from "../codeHref.ts";

export interface CodeCloneProps {
  projectId: number;
  projectSlug: string;
  cloneUrl: string;
  branch: string;
}

/**
 * How to take the code home: git's own URL, the Lore CLI, or a zip.
 */
const CodeClone = (props: CodeCloneProps) => {
  const { tr } = useI18n<I18n, "en">();
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant="outlined"
            className="max-sm:hidden"
            data-testid="code-clone"
          />
        }
      >
        <Terminal />
        {tr("code.clone")}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 gap-3 p-3">
        <CodeCloneBox
          projectSlug={props.projectSlug}
          cloneUrl={props.cloneUrl}
        />
        <Button
          size="sm"
          variant="outlined"
          className="self-start"
          nativeButton={false}
          render={
            <a href={codeArchiveHref(props.projectId, props.branch)} download />
          }
        >
          <Download />
          {tr("code.archive")}
        </Button>
      </PopoverContent>
    </Popover>
  );
};

export default CodeClone;
