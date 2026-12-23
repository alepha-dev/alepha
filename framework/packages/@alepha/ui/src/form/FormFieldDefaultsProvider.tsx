import * as React from "react";

void React;

import { createContext, type ReactNode, useContext } from "react";

export interface FormFieldDefaultsProviderProps {
  /**
   * The values the fields are compared with, nested as the form's own are.
   * `undefined` marks nothing.
   */
  value: Record<string, unknown> | undefined;
  children: ReactNode;
}

/**
 * Gives the fields inside it their default values, so that each one that
 * differs says so and offers to go back. Set by `<AutoForm defaultValues>`.
 */
export const FormFieldDefaultsProvider = (
  props: FormFieldDefaultsProviderProps,
) => {
  return (
    <FormFieldDefaultsContext.Provider value={props.value}>
      {props.children}
    </FormFieldDefaultsContext.Provider>
  );
};

/**
 * Context exemption: one form's default values, for the fields inside it.
 */
const FormFieldDefaultsContext = createContext<
  Record<string, unknown> | undefined
>(undefined);

/**
 * Read the ambient default values (see {@link FormFieldDefaultsProvider}).
 */
export function useFormFieldDefaults(): Record<string, unknown> | undefined {
  return useContext(FormFieldDefaultsContext);
}
