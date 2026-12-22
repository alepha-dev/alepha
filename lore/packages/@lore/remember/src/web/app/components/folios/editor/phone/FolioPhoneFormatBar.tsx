import { Button } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import {
  Bold,
  Heading,
  Link2,
  List,
  type LucideIcon,
  Paperclip,
} from "lucide-react";
import type { MouseEvent, ReactElement } from "react";

import { pickFiles } from "../../pickFiles.ts";
import type { FolioActionId } from "../header/folioMenuModel.ts";

export interface FolioPhoneFormatBarProps {
  onFormat: (id: FolioActionId) => void;
  onLink: () => void;
  /**
   * Absent where a file cannot be added: a new folio, a protected one.
   */
  onFile?: (file: File) => Promise<void>;
  onDone: () => void;
}

/**
 * A press must not take the caret from the text, which would close the
 * keyboard the bar sits on.
 */
const keepCaret = (event: MouseEvent) => event.preventDefault();

/**
 * What a phone writes with, above its keyboard (#Q5966).
 */
const FolioPhoneFormatBar = (props: FolioPhoneFormatBarProps): ReactElement => {
  const { tr } = useI18n();
  const { onFile } = props;

  const addFiles = async (): Promise<void> => {
    for (const file of await pickFiles()) await onFile?.(file);
  };

  const tools: Array<{
    key: string;
    icon: LucideIcon;
    label: string;
    run: () => void;
  }> = [
    {
      key: "heading",
      icon: Heading,
      label: tr("folios.slash.heading"),
      run: () => props.onFormat("insert.heading2"),
    },
    {
      key: "list",
      icon: List,
      label: tr("folios.slash.list"),
      run: () => props.onFormat("insert.bulletList"),
    },
    {
      key: "bold",
      icon: Bold,
      label: tr("folios.editor.action.bold"),
      run: () => props.onFormat("edit.bold"),
    },
    {
      key: "link",
      icon: Link2,
      label: tr("folios.slash.link"),
      run: props.onLink,
    },
    ...(onFile
      ? [
          {
            key: "file",
            icon: Paperclip,
            label: tr("folios.phone.add-file"),
            run: () => void addFiles(),
          },
        ]
      : []),
  ];

  return (
    <div
      role="group"
      aria-label={tr("folios.phone.format")}
      data-slot="folio-phone-format"
      className="border-border bg-card flex h-13 flex-none items-center gap-1 border-t px-2"
    >
      {tools.map((tool) => (
        <Button
          key={tool.key}
          type="button"
          size="icon-lg"
          variant="minimal"
          className="size-11"
          aria-label={tool.label}
          onMouseDown={keepCaret}
          onClick={tool.run}
        >
          <tool.icon className="size-4.5" />
        </Button>
      ))}
      <div className="flex-1" />
      <Button
        type="button"
        variant="minimal"
        className="text-primary text-[15px] font-semibold"
        onClick={props.onDone}
      >
        {tr("folios.phone.done")}
      </Button>
    </div>
  );
};

export default FolioPhoneFormatBar;
