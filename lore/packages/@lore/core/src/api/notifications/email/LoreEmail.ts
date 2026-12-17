import { $inject, Alepha } from "alepha";
import { render } from "alepha/react/email";
import type { ComponentType } from "react";

export interface LoreEmailRenderContext {
  baseUrl: string;
}

/**
 * Renders a Lore React email component through `alepha/react/email`, injecting
 * `baseUrl` from `PUBLIC_URL` at render time (trailing slashes stripped) so no
 * notification schema has to carry it (#Q5403).
 *
 * When `PUBLIC_URL` is unset or empty, `baseUrl` is `""` and `LoreEmailLayout`
 * omits the logo `<img>` tags rather than emitting broken relative URLs.
 */
export class LoreEmail {
  protected readonly alepha = $inject(Alepha);

  /**
   * Public base URL read from `PUBLIC_URL` at render time, with trailing
   * slashes stripped.
   */
  public baseUrl(): string {
    return String(this.alepha.env.PUBLIC_URL ?? "")
      .trim()
      .replace(/\/+$/, "");
  }

  /**
   * Turn an email component into a `$notification` `email.body` closure,
   * injecting `baseUrl` at render time.
   */
  public render<P extends LoreEmailRenderContext>(
    Component: ComponentType<P>,
  ): (variables: Omit<P, "baseUrl">) => Promise<string>;
  public render<V, P extends LoreEmailRenderContext>(
    Component: ComponentType<P>,
    mapProps: (variables: V) => Omit<P, "baseUrl">,
  ): (variables: V) => Promise<string>;
  public render<V, P extends LoreEmailRenderContext>(
    Component: ComponentType<P>,
    mapProps?: (variables: V) => Omit<P, "baseUrl">,
  ): (variables: V) => Promise<string> {
    const renderer = render(Component);
    return (variables: V) => {
      const props = mapProps ? mapProps(variables) : variables;
      return renderer({
        ...(props as object),
        baseUrl: this.baseUrl(),
      } as P);
    };
  }
}
