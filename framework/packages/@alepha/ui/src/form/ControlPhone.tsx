import * as React from "react";

void React;

import {
  type BaseInputField,
  parseField,
  useFieldValue,
  useFormState,
} from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import type { CountryCode } from "libphonenumber-js/min";
import { Check, X } from "lucide-react";
import {
  type ChangeEvent,
  type HTMLAttributes,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "../core/InputGroup.tsx";
import { ControlPhoneCountry } from "./ControlPhoneCountry.tsx";
import { FormField, formFieldAriaProps } from "./FormField.tsx";
import { useFormFieldAutoSave } from "./FormFieldAutoSaveProvider.tsx";
import { useFormFieldLayout } from "./FormFieldLayoutProvider.tsx";
import type { PhoneTyping } from "./phoneNumbers.ts";
import { useFieldErrorText } from "./useFieldErrorText.ts";
import { loadPhoneNumbers, usePhoneNumbers } from "./usePhoneNumbers.ts";

export interface ControlPhoneProps {
  /**
   * Bound `InputField` from `useForm`. Stores the number in E.164
   * (`+33612345678`).
   */
  input: BaseInputField;
  /**
   * Field label. Falls back to schema `title`.
   */
  label?: string;
  /**
   * Helper text shown below the field.
   */
  description?: string;
  /**
   * An error to show now. Wins over the form's own.
   */
  error?: string;
  /**
   * The country a number typed without its code belongs to, as an ISO code
   * (`"FR"`), and the one an empty field opens on. Defaults to the region of
   * the browser's language.
   */
  country?: string;
  /**
   * Disable the field.
   */
  disabled?: boolean;
  /**
   * Whether an optional field that holds a number shows a clear button. On by
   * default.
   */
  clearable?: boolean;
  /**
   * HTML `autocomplete` hint. Defaults to `"tel"`.
   */
  autoComplete?: string;
  /**
   * Focus the number on mount.
   */
  autoFocus?: boolean;
  /**
   * Placeholder of the number, shown beside the country's code.
   */
  placeholder?: string;
  /**
   * A status drawn at the end of the field while no button is there.
   */
  trailing?: ReactNode;
  /**
   * Forwarded to the number input.
   */
  inputProps?: HTMLAttributes<HTMLElement>;
}

/**
 * A phone number: the country's flag and calling code, opening a searchable
 * list, and beside them the national number, laid out as it is typed.
 *
 * The form receives E.164 whatever is typed: `06 12 34 56 78` in France is
 * `+33612345678`, and a number typed or pasted with its code switches the
 * country. A value stored in another form is shown the same way and left as
 * it is until somebody edits it. A number whose length its country does not
 * use is refused by the form (`FormModel.addCheck`), so it blocks the submit.
 *
 * ⚠️ The numbering tables are loaded when the first phone field mounts. Until
 * then this is a phone input of the same size showing the raw value, and what
 * is typed in it is read once they are there.
 */
export const ControlPhone = (props: ControlPhoneProps) => {
  const form = useFormState(props.input, ["error", "dirty"]);
  const errorText = useFieldErrorText();
  const { tr } = useI18n();
  const rowLayout = useFormFieldLayout() === "row";
  const autoSaveEnabled = useFormFieldAutoSave();
  const [value, setValue] = useFieldValue(props.input);
  const phones = usePhoneNumbers();
  const numberRef = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  // The last edit, kept for what the value cannot say: the country picked on
  // an empty field, or which one of `+1` it is.
  const [edit, setEdit] = useState<PhoneTyping>();

  const text = String(value ?? "");
  const country = useMemo(
    () => phones?.phoneCountry(props.country),
    [phones, props.country],
  );
  const stored = useMemo(
    () => (phones && country ? phones.splitPhone(text, country) : undefined),
    [phones, country, text],
  );
  // A value that is not the last edit's came from outside: a reset, a record
  // that arrived.
  const typing = phones && edit?.value === text ? edit : stored;

  // What was typed before the tables were there, or set by code, in the form
  // it was typed in. A loaded value is nobody's edit and is left alone.
  const unread =
    form.dirty && typing && typing.value !== text ? typing.value : undefined;
  useEffect(() => {
    if (unread !== undefined) props.input.set(unread);
  }, [unread, props.input]);

  // The caret stays after the same digits once the number is laid out again.
  useLayoutEffect(() => {
    const digits = caret.current;
    caret.current = null;
    const element = numberRef.current;
    if (digits === null || !phones || !edit || !element) return;
    if (document.activeElement !== element) return;
    const index = phones.caretIndex(edit.national, digits);
    element.setSelectionRange(index, index);
  }, [edit, phones]);

  const invalid = tr("controlPhone.invalid", {
    default: "This phone number is not valid",
  });
  const model = props.input?.form;
  const path = props.input?.path;
  useEffect(() => {
    if (!phones || !country || !model) return;
    return model.addCheck(path, (number) =>
      phones.isPhonePossible(String(number), country) ? undefined : invalid,
    );
  }, [phones, country, model, path, invalid]);

  if (!props.input?.props) return null;

  const meta = parseField(props.input, {
    label: props.label,
    description: props.description,
    error: form.error,
  });
  const error = props.error ?? errorText(meta.error);

  const commit = (next: PhoneTyping) => {
    setEdit(next);
    if (next.value !== text) setValue(next.value);
  };

  const onChange = (event: ChangeEvent<HTMLInputElement>) => {
    const { value: typed, selectionStart } = event.target;
    if (!phones || !typing) {
      setValue(typed);
      return;
    }
    const { inputType } = event.nativeEvent as InputEvent;
    const next = phones.editPhone(
      typing.national,
      typed,
      selectionStart ?? typed.length,
      inputType === "deleteContentForward",
      typing.country,
    );
    caret.current = next.caretDigits;
    commit(next.typing);
  };

  const onPick = (code: CountryCode) => {
    if (phones && typing) commit(phones.typePhone(typing.national, code));
  };

  const showSave = autoSaveEnabled && !!form.dirty && !props.disabled;
  const showClear =
    !showSave &&
    !meta.required &&
    text !== "" &&
    !props.disabled &&
    props.clearable !== false;

  return (
    <FormField
      onBlur={() => props.input.form?.blur(props.input.path)}
      id={meta.id}
      label={meta.label}
      description={meta.description}
      error={error}
      required={meta.required}
    >
      <InputGroup
        data-disabled={props.disabled || undefined}
        className={rowLayout ? "sm:w-64" : undefined}
      >
        <InputGroupAddon align="inline-start" className="ps-2">
          {phones && typing ? (
            <ControlPhoneCountry
              phones={phones}
              country={typing.country}
              disabled={props.disabled}
              onPick={onPick}
              numberRef={numberRef}
            />
          ) : (
            // The country's place, so the number does not move once it is
            // there. The margin is the one the addon takes around a button.
            <span aria-hidden className="ms-[-0.3rem] h-6 min-w-20" />
          )}
        </InputGroupAddon>
        <InputGroupInput
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          {...props.inputProps}
          {...formFieldAriaProps({
            id: meta.id,
            error,
            description: meta.description,
            required: meta.required,
          })}
          ref={numberRef}
          id={meta.id}
          name={props.input.props.name}
          type="tel"
          // A number reads left to right in every language: without this its
          // groups are laid out backwards on an Arabic page.
          dir="ltr"
          className="tabular-nums rtl:text-right"
          autoComplete={props.autoComplete ?? "tel"}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- forwarded only when the caller asked, see `autoFocus` in `Control.tsx`
          autoFocus={props.autoFocus}
          disabled={props.disabled}
          placeholder={props.placeholder}
          value={typing?.national ?? text}
          onChange={onChange}
          onFocus={(event) => {
            props.inputProps?.onFocus?.(event);
            // Asks again after a download that failed.
            void loadPhoneNumbers();
          }}
          onKeyDown={(event) => {
            props.inputProps?.onKeyDown?.(event);
            if (event.defaultPrevented || event.key !== "Enter") return;
            // Auto-save leaves a typed field to Enter and the tick below, as
            // it does for a text input.
            if (!showSave) return;
            event.preventDefault();
            void props.input.form.submit();
          }}
        />
        {(showSave || showClear || props.trailing != null) && (
          <InputGroupAddon align="inline-end">
            {showSave ? (
              <InputGroupButton
                size="icon-xs"
                aria-label={tr("autoForm.save", { default: "Save" })}
                className="text-primary hover:text-primary/80"
                onClick={() => void props.input.form.submit()}
              >
                <Check />
              </InputGroupButton>
            ) : showClear ? (
              <InputGroupButton
                size="icon-xs"
                aria-label={tr("control.clear", { default: "Clear" })}
                data-slot="control-clear"
                onClick={() => setValue(undefined)}
              >
                <X />
              </InputGroupButton>
            ) : (
              <span data-slot="control-trailing" className="flex items-center">
                {props.trailing}
              </span>
            )}
          </InputGroupAddon>
        )}
      </InputGroup>
    </FormField>
  );
};
