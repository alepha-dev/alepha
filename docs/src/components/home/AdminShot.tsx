export interface AdminShotProps {
  base: string;
  label: string;
  /** The `alt` text before the label. Defaults to the admin panel's. */
  altPrefix?: string;
  /** The captures' pixel size, so the frame holds its shape before they load. */
  width?: number;
  height?: number;
  className?: string;
}

/**
 * One screenshot, in both themes.
 *
 * The swap is CSS rather than `<picture media="(prefers-color-scheme)">`,
 * because this site's theme is an explicit `data-theme` on the root element: a
 * media query would ignore the header toggle and show a light screenshot to
 * someone who just chose dark.
 */
const AdminShot = (props: AdminShotProps) => {
  const width = props.width ?? 1680;
  const height = props.height ?? 1000;
  const prefix = props.altPrefix ?? "Alepha admin panel";
  return (
    <>
      <img
        src={`${props.base}-light.png`}
        alt={`${prefix}: ${props.label}`}
        className={`admin-shot admin-shot-light ${props.className ?? ""}`}
        width={width}
        height={height}
        loading="lazy"
      />
      <img
        src={`${props.base}-dark.png`}
        alt=""
        aria-hidden="true"
        className={`admin-shot admin-shot-dark ${props.className ?? ""}`}
        width={width}
        height={height}
        loading="lazy"
      />
    </>
  );
};

export default AdminShot;
