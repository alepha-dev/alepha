import { cn } from "@alepha/ui";
import { type BaseInputField, useFieldValue } from "alepha/react/form";
import type { KeyboardEvent } from "react";

import { BotSprites } from "../../../../schemas/BotSprites.ts";
import BotSprite from "../BotSprite.tsx";

export interface BotSpritePickerProps {
  /**
   * The bot form's `sprite` field: a gallery name, or none until picked.
   */
  input: BaseInputField;
  /**
   * The group's accessible name.
   */
  label: string;
  /**
   * The sprite shown as picked while the field is empty: the one the server
   * gives a new bot from its handle.
   */
  fallback?: string;
  disabled?: boolean;
}

/**
 * The bot form's sprite picker (#Q5811): the 15 gallery sprites in a grid,
 * one picked. A radio group: one tab stop (the picked sprite), the arrow keys
 * move the pick, left and right by one, up and down by a row.
 */
const BotSpritePicker = (props: BotSpritePickerProps) => {
  const [value, setValue] = useFieldValue(props.input);
  const picked = typeof value === "string" && value ? value : props.fallback;
  const names = BotSprites.NAMES;
  const focusable = picked && names.includes(picked) ? picked : names[0];
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowDown: COLUMNS,
      ArrowUp: -COLUMNS,
    }[event.key];
    if (!step || props.disabled) return;
    event.preventDefault();
    const from = names.indexOf(focusable);
    const next = names[(from + step + names.length) % names.length];
    setValue(next);
    event.currentTarget
      .closest('[role="radiogroup"]')
      ?.querySelector<HTMLButtonElement>(`[data-sprite-option="${next}"]`)
      ?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={props.label}
      className="grid w-max grid-cols-5 gap-1.5 p-0.5"
      data-testid="bot-sprite-picker"
    >
      {BotSprites.NAMES.map((name) => {
        const checked = name === picked;
        return (
          <button
            key={name}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={name === focusable ? 0 : -1}
            data-sprite-option={name}
            aria-label={name}
            title={name}
            disabled={props.disabled}
            onClick={() => setValue(name)}
            onKeyDown={onKeyDown}
            data-testid={`bot-sprite-option-${name}`}
            className={cn(
              "focus-visible:ring-ring rounded-[10px] p-0.5 transition outline-none focus-visible:ring-2",
              checked ? "ring-primary ring-2" : "opacity-80 hover:opacity-100",
            )}
          >
            <BotSprite sprite={name} className="size-9" />
          </button>
        );
      })}
    </div>
  );
};

/**
 * The grid's width, which the arrow keys move up and down by.
 */
const COLUMNS = 5;

export default BotSpritePicker;
