import { type ReactNode, ViewTransition } from "react";

/** Where on the list a post's title can be clicked. */
export type BlogTitlePlace = "latest" | "side" | "row";

/**
 * The title that was last followed from the list to its post, as
 * `place:slug`. A post is listed up to three times and a view transition
 * name must be unique on the page, so only the title that was clicked takes
 * the name, and the list remembers it for the way back.
 *
 * Module state, written in the browser only (a click, an effect): on the
 * server it stays empty, so no request sees another's.
 */
let followed: string | undefined;

export const blogTitleOrigin = {
  read: () => followed,
  follow: (place: BlogTitlePlace, slug: string) => {
    followed = `${place}:${slug}`;
    return followed;
  },
  /**
   * A post opened without going through the list, by its URL or from another
   * post: going back to the list lands its title on its row.
   */
  arrive: (slug: string) => {
    if (!followed?.endsWith(`:${slug}`)) {
      followed = `row:${slug}`;
    }
  },
};

export interface BlogTitleShareProps {
  slug: string;
  /** Whether this is the title that moves, among those of the same post. */
  active: boolean;
  children: ReactNode;
}

/**
 * Marks a post's title as the one element shared by the list and the post:
 * on a navigation between the two it travels from one place to the other
 * instead of fading with its page. Styled by `.blog-title` in the CSS.
 */
const BlogTitleShare = (props: BlogTitleShareProps) =>
  props.active ? (
    <ViewTransition
      name={`blog-title-${props.slug}`}
      share="blog-title"
      default="none"
    >
      {props.children}
    </ViewTransition>
  ) : (
    props.children
  );

export default BlogTitleShare;
