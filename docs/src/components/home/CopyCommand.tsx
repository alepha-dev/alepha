import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  useToast,
} from "@alepha/ui";
import { IconCheck, IconCopy } from "@tabler/icons-react";
import { useCallback, useState } from "react";

export interface CopyCommandProps {
  command: string;
}

/**
 * A shell command to copy, as the apps draw a read-only field with an action:
 * an `InputGroup`, its copy button inside, and a toast once it is copied.
 */
const CopyCommand = (props: CopyCommandProps) => {
  const toast = useToast();
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(() => {
    void navigator.clipboard.writeText(props.command);
    toast.success("Copied to the clipboard");
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [props.command, toast]);

  return (
    <InputGroup className="copy-command h-11 bg-[var(--color-bg-panel)]">
      <InputGroupAddon>
        <InputGroupText className="font-mono">{">_"}</InputGroupText>
      </InputGroupAddon>
      <code className="copy-command-text">{props.command}</code>
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          size="icon-sm"
          onClick={handleCopy}
          aria-label={
            copied ? "Copied to clipboard" : "Copy command to clipboard"
          }
        >
          {copied ? (
            <IconCheck aria-hidden="true" />
          ) : (
            <IconCopy aria-hidden="true" />
          )}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
};

export default CopyCommand;
