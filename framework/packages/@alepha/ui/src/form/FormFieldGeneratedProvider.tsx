import * as React from "react";

void React;

import { createContext, type ReactNode, useContext } from "react";

export interface FormFieldGenerated {
  /**
   * The field was placed by an `<AutoForm>`, not by hand. It then draws no
   * icon guessed from its type, only one that was named.
   */
  generated: boolean;
  /**
   * A card or a group box is already drawn around the field: a nested object
   * or list draws none of its own.
   */
  framed: boolean;
}

export interface FormFieldGeneratedProviderProps {
  /**
   * @see FormFieldGenerated.framed
   */
  framed: boolean;
  children: ReactNode;
}

/**
 * Set by `<AutoForm>` around its fields, and again by each box drawn inside
 * it.
 */
export const FormFieldGeneratedProvider = (
  props: FormFieldGeneratedProviderProps,
) => {
  return (
    <FormFieldGeneratedContext.Provider
      value={props.framed ? FRAMED : UNFRAMED}
    >
      {props.children}
    </FormFieldGeneratedContext.Provider>
  );
};

const FRAMED: FormFieldGenerated = { generated: true, framed: true };
const UNFRAMED: FormFieldGenerated = { generated: true, framed: false };

/**
 * Context exemption: what one form draws around the fields inside it, which
 * changes with each box they are nested in.
 */
const FormFieldGeneratedContext = createContext<FormFieldGenerated>({
  generated: false,
  framed: false,
});

/**
 * Read what surrounds the field (see {@link FormFieldGeneratedProvider}).
 */
export function useFormFieldGenerated(): FormFieldGenerated {
  return useContext(FormFieldGeneratedContext);
}
