import { InspectorSection } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import type { TouchedFileEntry } from "../assistantTouchedFiles.ts";
import { sessionFileDelta } from "./sessionFiles.ts";
import SessionTouchedFile from "./SessionTouchedFile.tsx";
import type { SessionFiles } from "./useSessionFiles.ts";

export interface SessionTouchedFilesProps {
  /**
   * Changed files first, as `collectTouchedFiles` returns them.
   */
  touched: TouchedFileEntry[];
  /**
   * The pane that opens them, when their repository can be read.
   */
  files?: SessionFiles;
  onFocusStep: (stepId: string) => void;
}

/**
 * How many read files show before the rest is asked for.
 */
const READ_CAP = 8;

/**
 * The files a session changed, then the ones it only read.
 */
const SessionTouchedFiles = (props: SessionTouchedFilesProps) => {
  const { tr } = useI18n();
  const { files, touched } = props;
  const [all, setAll] = useState(false);
  const changed = touched.filter((it) => it.kind === "edit");
  const read = touched.filter((it) => it.kind === "read");
  const more = read.length - READ_CAP;
  const row = (file: TouchedFileEntry) => (
    <SessionTouchedFile
      key={file.path}
      file={file}
      delta={files && sessionFileDelta(files.steps, file.path)}
      onOpen={files && (() => files.open(file.path))}
      onFocusStep={props.onFocusStep}
    />
  );
  if (!touched.length) {
    return (
      <InspectorSection title={tr("assistant.files.title")} separator>
        <p className="text-muted-foreground flex min-h-[30px] items-center text-[13px]">
          {tr("assistant.files.none")}
        </p>
      </InspectorSection>
    );
  }
  return (
    <>
      {changed.length > 0 && (
        <InspectorSection title={tr("assistant.files.changed")} separator>
          <ul className="flex flex-col">{changed.map(row)}</ul>
        </InspectorSection>
      )}
      {read.length > 0 && (
        <InspectorSection title={tr("assistant.files.read")} separator>
          <ul className="flex flex-col">
            {(all ? read : read.slice(0, READ_CAP)).map(row)}
          </ul>
          {more > 0 && (
            <button
              type="button"
              data-testid="inspector-touched-files-toggle"
              onClick={() => setAll(!all)}
              className="text-muted-foreground hover:text-foreground self-start py-0.5 text-xs transition-colors"
            >
              {all
                ? tr("assistant.files.fewer")
                : tr("assistant.files.more", { args: [String(more)] })}
            </button>
          )}
        </InspectorSection>
      )}
    </>
  );
};

export default SessionTouchedFiles;
