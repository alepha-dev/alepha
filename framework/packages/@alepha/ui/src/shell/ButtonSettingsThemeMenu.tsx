import * as React from "react";

void React;

import { useStore } from "alepha/react";
import { type UiTheme, uiThemeListAtom, useTheme } from "alepha/react/ui";
import { Palette, Pencil, Plus } from "lucide-react";

import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../core/DropdownMenu.tsx";
import { ButtonThemeSwatch } from "./ButtonThemeSwatch.tsx";

export interface ButtonSettingsThemeMenuProps {
  /**
   * Submenu label. Defaults to `"Theme"`.
   */
  label?: string;

  /**
   * Labels of the custom themes' part, English by default. `edit` is given
   * the theme's name.
   */
  labels?: {
    custom?: string;
    create?: string;
    edit?: (name: string) => string;
  };

  /**
   * Called by the last entry, "New custom theme…". Absent, there is no such
   * entry.
   */
  onCreateTheme?: () => void;

  /**
   * Called by "Edit <name>…", which follows the user's own themes while one
   * of them is selected. Absent, there is no such entry.
   */
  onEditTheme?: (theme: UiTheme) => void;
}

/**
 * The theme picker as a submenu: the menu form of {@link ButtonTheme}, reading
 * the same `uiThemeListAtom` and writing the same `useTheme()` selection.
 *
 * The user's own themes (those with a `base`) are a group of their own, after
 * the app's. Another one is edited by selecting it first: a radio item cannot
 * hold a second control that a keyboard or a screen reader reaches.
 *
 * Renders nothing when there is nothing to choose: 0 or 1 theme, and no
 * `onCreateTheme`.
 */
export const ButtonSettingsThemeMenu = (
  props: ButtonSettingsThemeMenuProps,
) => {
  const { theme, setTheme } = useTheme();
  const [list] = useStore(uiThemeListAtom);
  const themes = list ?? [];
  const { onCreateTheme, onEditTheme } = props;

  if (themes.length <= 1 && !onCreateTheme) {
    return null;
  }

  const custom = themes.filter((it) => it.base);
  const selected = custom.find((it) => it.id === theme);

  const radios = (items: UiTheme[]) => (
    <DropdownMenuRadioGroup
      value={theme}
      onValueChange={(id: string) => setTheme(id)}
    >
      {items.map((t) => (
        <DropdownMenuRadioItem key={t.id} value={t.id} closeOnClick>
          {t.swatch && <ButtonThemeSwatch colors={t.swatch} />}
          <span className="min-w-0 truncate">{t.label}</span>
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Palette className="size-4" />
        {props.label ?? "Theme"}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className={onCreateTheme ? "w-56" : "w-48"}>
        {radios(themes.filter((it) => !it.base))}
        {custom.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>
                {props.labels?.custom ?? "Your themes"}
              </DropdownMenuLabel>
              {radios(custom)}
            </DropdownMenuGroup>
            {onEditTheme && selected && (
              <DropdownMenuItem onClick={() => onEditTheme(selected)}>
                <span className="flex size-6 shrink-0 items-center justify-center">
                  <Pencil className="size-4" />
                </span>
                <span className="min-w-0 truncate">
                  {props.labels?.edit?.(selected.label) ??
                    `Edit ${selected.label}…`}
                </span>
              </DropdownMenuItem>
            )}
          </>
        )}
        {onCreateTheme && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onCreateTheme()}>
              <span className="flex size-6 shrink-0 items-center justify-center">
                <Plus className="size-4" />
              </span>
              {props.labels?.create ?? "New custom theme…"}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
};
