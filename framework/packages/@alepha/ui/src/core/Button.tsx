import { Link } from "alepha/react/router";

import { ButtonBase, type ButtonBaseProps } from "./ButtonBase.tsx";

export type ButtonProps = ButtonBaseProps & {
  /**
   * Makes the button a link to this address, looking exactly as it would
   * as a button: `variant` and `intent` are unchanged by it.
   *
   * An app path renders Alepha's `<Link>`, so a plain click routes in place
   * and a modified click opens a new tab. An absolute URL (`https:`,
   * `mailto:`, `//host`) renders a plain `<a>`, since the router has no
   * route for it. Either way the button stops being a native `<button>`
   * (`nativeButton={false}`) and announces itself as a link
   * (`role="link"`), which is what every hand-written `render={<Link />}`
   * had to spell out.
   */
  href?: string;
  /**
   * The anchor's `target`, with `href` only. `_blank` without a `rel`
   * gets `noreferrer`.
   */
  target?: string;
  /**
   * The anchor's `rel`, with `href` only.
   */
  rel?: string;
};

/**
 * An address the router cannot route: a scheme (`https:`, `mailto:`) or a
 * protocol-relative `//host`.
 */
const EXTERNAL_HREF = /^([a-z][a-z0-9+.-]*:|\/\/)/i;

/**
 * The button of the kit, or a link that looks like one with `href`. Its look,
 * its variants and its busy state are {@link ButtonBase}'s.
 */
const Button = (props: ButtonProps) => {
  const { href, target, rel, ...rest } = props;
  if (href === undefined) {
    return <ButtonBase {...rest} />;
  }
  return (
    <ButtonBase
      {...rest}
      render={
        EXTERNAL_HREF.test(href) ? (
          <a
            href={href}
            target={target}
            rel={rel ?? (target === "_blank" ? "noreferrer" : undefined)}
          />
        ) : (
          <Link href={href} target={target} rel={rel} />
        )
      }
      nativeButton={false}
      role="link"
    />
  );
};

export { Button };
export {
  type ButtonIntent,
  type ButtonVariant,
  type ButtonVariantProps,
  buttonVariants,
} from "./ButtonBase.tsx";
