/**
 * Schema-driven forms.
 *
 * `AutoForm` renders a complete form from a `z.object()` schema, driven by the
 * `$control` metadata on each field. `Control` is the per-field dispatcher it
 * uses, and `ControlSelect`, `ControlDate`, `ControlDateRange`,
 * `ControlNumber`, `ControlPassword`, `ControlPhone`, `ControlUpload`,
 * `ControlArray` and `ControlObject` are the renderers behind it: reach for
 * them directly to lay a form out by hand. `FormField` is the label, description and error frame they
 * share, and `resizeImage` shrinks an upload before it leaves the browser.
 *
 * A boolean field is a Yes / No select by default, so an `.optional()` one can
 * be left empty (`undefined`) and put back there with its clear button. A
 * `.default(x)` one starts on its default, with no required marker and no
 * clear button: emptied, it would submit its default anyway. Pass `switch`
 * (`<Control switch />` or `$control: { switch: true }`) for an on/off
 * toggle, which always holds `true` or `false`.
 *
 * A phone number (`z.e164()`, or any string whose format is `tel`) is a
 * country picker beside the number, laid out as it is typed and held in E.164.
 * The numbering tables behind it are loaded when such a field mounts.
 *
 * Pairs with `useForm` from `alepha/react/form`.
 *
 * @module alepha.ui.form
 */

export {
  AutoForm,
  type AutoFormAction,
  type AutoFormGroup,
  type AutoFormProps,
  type AutoFormSubmitProps,
} from "./AutoForm.tsx";
export {
  Control,
  type ControlProps,
  readSchemaControl,
  useDynamicControlRefresh,
} from "./Control.tsx";
export { ControlArray, type ControlArrayProps } from "./ControlArray.tsx";
export { ControlDate, type ControlDateProps } from "./ControlDate.tsx";
export {
  ControlDateRange,
  type ControlDateRangeProps,
} from "./ControlDateRange.tsx";
export { ControlNumber, type ControlNumberProps } from "./ControlNumber.tsx";
export { ControlObject, type ControlObjectProps } from "./ControlObject.tsx";
export {
  ControlPassword,
  type ControlPasswordProps,
} from "./ControlPassword.tsx";
export { ControlPhone, type ControlPhoneProps } from "./ControlPhone.tsx";
export {
  ControlSelect,
  type ControlSelectProps,
  type ControlSelectSize,
  type SelectOption,
} from "./ControlSelect.tsx";
export { ControlUpload, type ControlUploadProps } from "./ControlUpload.tsx";
export {
  FormField,
  type FormFieldA11y,
  formFieldAriaProps,
  formFieldDescriptionId,
  formFieldErrorId,
  type FormFieldProps,
  useFormFieldA11y,
} from "./FormField.tsx";
export {
  FORM_FIELD_DESCRIPTION_INLINE_MAX,
  FormFieldDescriptionTip,
  type FormFieldDescriptionTipProps,
} from "./FormFieldDescriptionTip.tsx";
export {
  FormFieldAutoSaveProvider,
  type FormFieldAutoSaveProviderProps,
  useFormFieldAutoSave,
} from "./FormFieldAutoSaveProvider.tsx";
export {
  type FormFieldGenerated,
  FormFieldGeneratedProvider,
  type FormFieldGeneratedProviderProps,
  useFormFieldGenerated,
} from "./FormFieldGeneratedProvider.tsx";
export {
  type FormFieldLayout,
  FormFieldLayoutProvider,
  type FormFieldLayoutProviderProps,
  useFormFieldLayout,
} from "./FormFieldLayoutProvider.tsx";
export {
  FormFieldRequiredMarkerProvider,
  type FormFieldRequiredMarkerProviderProps,
  useFormFieldRequiredMarker,
} from "./FormFieldRequiredMarkerProvider.tsx";
export {
  DEFAULT_EMAIL_DOMAINS,
  emailDomainCompletion,
} from "./emailDomainCompletion.ts";
export { spanClass, widthFor } from "./grid.tsx";
export { resizeImage, type ResizeImageOptions } from "./resizeImage.ts";
