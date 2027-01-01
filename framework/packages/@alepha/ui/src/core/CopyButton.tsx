import * as React from "react";

void React;

import { useI18n } from "alepha/react/i18n";
import { Check, Copy } from "lucide-react";
import type { ReactNode } from "react";

import { Button, type ButtonProps } from "./Button.tsx";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./Tooltip.tsx";
import { useClipboard } from "./useClipboard.ts";

export interface CopyButtonProps extends Omit<
  ButtonProps,
  "onClick" | "children" | "onCopy"
> {
  /**
   * Text written to the clipboard when clicked.
   */
  value: string;
  /**
   * Accessible label (`aria-label`) when idle. Also used as tooltip text when
   * `tooltip` is `true`. Defaults to `"Copy"`.
   */
  label?: string;
  /**
   * Accessible label (`aria-label`) and tooltip text while `copied` is true.
   * Defaults to `"Copied"`.
   */
  copiedLabel?: string;
  /**
   * Optional visible label rendered beside the icon. When omitted, renders an
   * icon-only button defaulting to `size="icon-sm"`.
   */
  children?: ReactNode;
  /**
   * Optional visible label rendered while `copied` is true. Defaults to
   * `children` when omitted.
   */
  copiedChildren?: ReactNode;
  /**
   * Show a tooltip over the button. Pass `true` to use `label` / `copiedLabel`:
   * a click then leaves it open, saying the value was copied. Pass a string
   * for fixed tooltip text, closed by a click.
   */
  tooltip?: boolean | string;
  /**
   * Duration in milliseconds before the check icon returns to the copy icon.
   *
   * @default 1500
   */
  timeout?: number;
  /**
   * Optional success toast message shown after the clipboard write resolves.
   */
  copiedMessage?: string;
  /**
   * Optional error toast message shown if copying fails (`true` to toast the
   * underlying error message, or a custom string).
   */
  errorMessage?: string | boolean;
  /**
   * Icon class name override.
   *
   * @default "size-3.5"
   */
  iconClassName?: string;
  /**
   * Called after each copy attempt settles (`true` on success, `false` on
   * failure).
   */
  onCopy?: (ok: boolean) => void;
}

/**
 * Button that copies `value` to the clipboard via {@link useClipboard},
 * toggling between `Copy` and `Check` icons with accessible labelling and an
 * optional tooltip.
 */
export const CopyButton = (props: CopyButtonProps) => {
  const { tr } = useI18n();
  const {
    value,
    label,
    copiedLabel,
    children,
    copiedChildren,
    tooltip,
    timeout,
    copiedMessage,
    errorMessage,
    iconClassName,
    onCopy,
    variant,
    size,
    type,
    ...rest
  } = props;

  const { copy, copied } = useClipboard({
    timeout,
    copiedMessage,
    errorMessage,
  });

  const idleText = label ?? tr("clipboard.copy", { default: "Copy" });
  const doneText = copiedLabel ?? tr("clipboard.copied", { default: "Copied" });
  const iconClass = iconClassName ?? "size-3.5";
  const isIconOnly = children === undefined && copiedChildren === undefined;

  const handleClick = async () => {
    const ok = await copy(value);
    onCopy?.(ok);
  };

  const buttonNode = (
    <Button
      type={type ?? "button"}
      variant={variant ?? "outlined"}
      size={size ?? (isIconOnly ? "icon-sm" : "sm")}
      aria-label={
        isIconOnly ? (copied ? doneText : idleText) : rest["aria-label"]
      }
      onClick={() => void handleClick()}
      {...rest}
    >
      {copied ? (
        <Check className={iconClass} />
      ) : (
        <Copy className={iconClass} />
      )}
      {copied ? (copiedChildren ?? children) : children}
    </Button>
  );

  if (!tooltip) {
    return buttonNode;
  }

  const tooltipText =
    typeof tooltip === "string" ? tooltip : copied ? doneText : idleText;

  return (
    <TooltipProvider>
      <Tooltip>
        {/* Open through the click when the tooltip follows the state:
            closing on it would hide the "Copied" it switches to. */}
        <TooltipTrigger
          closeOnClick={typeof tooltip === "string"}
          render={buttonNode}
        />
        <TooltipContent>{tooltipText}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
};
