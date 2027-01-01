import {
  CopyButton,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

export interface CodeCloneBoxProps {
  projectSlug: string;
  cloneUrl: string;
}

/**
 * How to get a repository (#Q4133): the plain `.git` URL for any git client,
 * and `lore clone`, which installs the credential helper.
 */
const CodeCloneBox = (props: CodeCloneBoxProps) => {
  const { tr } = useI18n<I18n, "en">();
  const lines = [
    {
      key: "url",
      label: tr("code.clone.url"),
      copy: tr("code.clone.copyUrl"),
      value: props.cloneUrl,
    },
    {
      key: "lore",
      label: tr("code.clone.lore"),
      copy: tr("code.clone.copyCommand"),
      value: `lore clone ${props.projectSlug}`,
    },
  ];
  return (
    <div className="flex flex-col gap-3" data-testid="code-clone-box">
      {lines.map((line) => (
        <div key={line.key} className="flex flex-col gap-1">
          <span className="text-muted-foreground text-xs">{line.label}</span>
          <InputGroup>
            <InputGroupInput
              readOnly
              value={line.value}
              aria-label={line.label}
              className="font-mono text-xs"
            />
            <InputGroupAddon align="inline-end">
              <CopyButton
                value={line.value}
                size="icon-xs"
                variant="minimal"
                label={line.copy}
                tooltip
              />
            </InputGroupAddon>
          </InputGroup>
        </div>
      ))}
    </div>
  );
};

export default CodeCloneBox;
