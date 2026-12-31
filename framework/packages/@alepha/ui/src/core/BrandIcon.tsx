import * as React from "react";

void React;

import type { SVGProps } from "react";

import { cn } from "./utils.ts";

export interface BrandIconProps extends SVGProps<SVGSVGElement> {
  /**
   * Auth provider key (e.g. `"google"`, `"apple"`, `"github"`). Known brands
   * render their logo; anything else falls back to a generic globe so new
   * providers still show something sensible.
   */
  provider: string;
}

/**
 * The providers `BrandIcon` has a logo for.
 */
const BRANDS = new Set(["google", "apple", "github"]);

/**
 * Whether `BrandIcon` draws this provider's own logo rather than the generic
 * globe, so a caller knows when the icon says enough without a name.
 */
export const hasBrandIcon = (provider: string): boolean => BRANDS.has(provider);

/**
 * Theme-friendly auth-provider logo. GitHub and Apple are monochrome marks
 * drawn with `fill="currentColor"`, so they inherit the surrounding text
 * color and read on both light and dark surfaces. Google uses its official
 * multicolor mark. Unknown providers fall back to a `currentColor` globe.
 */
export const BrandIcon = (props: BrandIconProps) => {
  const { provider, className, ...rest } = props;
  const cls = cn("size-4 shrink-0", className);

  switch (provider) {
    case "google":
      return (
        <svg
          viewBox="0 0 24 24"
          className={cls}
          role="img"
          aria-label="Google"
          {...rest}
        >
          <path
            fill="#4285F4"
            d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
          />
          <path
            fill="#34A853"
            d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
          />
          <path
            fill="#FBBC05"
            d="M5.84 14.1c-.22-.66-.35-1.36-.35-2.1s.13-1.44.35-2.1V7.06H2.18A11 11 0 0 0 1 12c0 1.77.43 3.45 1.18 4.94l3.66-2.84z"
          />
          <path
            fill="#EA4335"
            d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84C6.71 7.3 9.14 5.38 12 5.38z"
          />
        </svg>
      );

    case "apple":
      return (
        <svg
          viewBox="0 0 24 24"
          className={cls}
          fill="currentColor"
          role="img"
          aria-label="Apple"
          {...rest}
        >
          <path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.51 4.09l-.02-.01M12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z" />
        </svg>
      );

    case "github":
      return (
        <svg
          viewBox="0 0 24 24"
          className={cls}
          fill="currentColor"
          role="img"
          aria-label="GitHub"
          {...rest}
        >
          <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23a11.5 11.5 0 0 1 3-.405c1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
        </svg>
      );

    default:
      return (
        <svg
          viewBox="0 0 24 24"
          className={cls}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          role="img"
          aria-label={provider}
          {...rest}
        >
          <circle cx="12" cy="12" r="10" />
          <path d="M2 12h20" />
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
        </svg>
      );
  }
};
