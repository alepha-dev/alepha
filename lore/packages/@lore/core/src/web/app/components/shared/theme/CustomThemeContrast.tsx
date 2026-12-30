import { useI18n } from "alepha/react/i18n";
import { Check, TriangleAlert } from "lucide-react";

import { CustomThemes } from "../../../../../schemas/CustomThemes.ts";
import type { ThemeColors } from "../../../../../schemas/themeColorsSchema.ts";

export interface CustomThemeContrastProps {
  colors: ThemeColors;
}

/**
 * How the colours of one mode read, as advice: nothing here blocks a save.
 */
const CustomThemeContrast = (props: CustomThemeContrastProps) => {
  const { tr } = useI18n();
  return (
    <ul
      aria-label={tr("theme.dialog.contrast")}
      className="flex flex-col gap-1 text-xs"
    >
      {CustomThemes.contrast(props.colors).map(({ pair, ratio, enough }) => (
        <li
          key={pair}
          data-pair={pair}
          data-enough={enough}
          className="flex items-start gap-1.5"
        >
          {enough ? (
            <Check
              aria-hidden
              className="text-success-text size-3.5 shrink-0"
            />
          ) : (
            <TriangleAlert
              aria-hidden
              className="text-warning-text size-3.5 shrink-0"
            />
          )}
          <span className={enough ? "text-muted-foreground" : undefined}>
            {tr(
              enough
                ? "theme.dialog.contrast.enough"
                : "theme.dialog.contrast.low",
              {
                args: [
                  tr(`theme.dialog.contrast.${pair}`),
                  // Rounded down: 4.49 is not enough, and must not read 4.5.
                  (Math.floor(ratio * 10) / 10).toFixed(1),
                ],
              },
            )}
          </span>
        </li>
      ))}
    </ul>
  );
};

export default CustomThemeContrast;
