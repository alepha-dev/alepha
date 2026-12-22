import { useI18n } from "alepha/react/i18n";
import type { KeyboardEvent, ReactElement } from "react";

export interface FolioTitleProps {
  value: string;
  /**
   * Absent for a reader who cannot write.
   */
  onChange?: (title: string) => void;
}

const CLASS_NAME =
  "text-[1.75em] leading-tight font-semibold tracking-tight text-balance";

/**
 * The folio's title at the top of its text (#Q5965), typed where it is
 * read. Enter goes to the text: a title has one line.
 */
const FolioTitle = (props: FolioTitleProps): ReactElement => {
  const { tr } = useI18n();
  const { onChange } = props;

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.currentTarget
      .closest('[data-slot="folio-document"]')
      ?.querySelector<HTMLElement>(".cm-content")
      ?.focus();
  };

  return (
    <h1 data-slot="folio-title" className="mb-5">
      {onChange ? (
        <textarea
          rows={1}
          maxLength={200}
          value={props.value}
          placeholder={tr("folios.title-placeholder")}
          aria-label={tr("folios.title-label")}
          onChange={(event) => onChange(event.target.value.replace(/\n/g, " "))}
          onKeyDown={onKeyDown}
          className={`placeholder:text-muted-foreground/60 block field-sizing-content w-full resize-none overflow-hidden bg-transparent outline-none ${CLASS_NAME}`}
        />
      ) : (
        <span className={`block ${CLASS_NAME}`}>
          {props.value || tr("folios.title-placeholder")}
        </span>
      )}
    </h1>
  );
};

export default FolioTitle;
