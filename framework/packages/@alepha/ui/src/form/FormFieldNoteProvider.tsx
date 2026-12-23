import * as React from "react";

void React;

import { createContext, type ReactNode, useContext } from "react";

export interface FormFieldNoteProviderProps {
  note: ReactNode;
  children: ReactNode;
}

/**
 * Hands a line about a field to the `<FormField>` that draws its label,
 * whichever control stands between the two.
 */
export const FormFieldNoteProvider = (props: FormFieldNoteProviderProps) => {
  return (
    <FormFieldNoteContext.Provider value={props.note}>
      {props.children}
    </FormFieldNoteContext.Provider>
  );
};

/**
 * Context exemption: a line about one field, from its `Control` to the
 * `FormField` inside it. Every field on a page has its own.
 */
const FormFieldNoteContext = createContext<ReactNode>(undefined);

/**
 * Read the line to draw under the field's label (see
 * {@link FormFieldNoteProvider}).
 */
export function useFormFieldNote(): ReactNode {
  return useContext(FormFieldNoteContext);
}
