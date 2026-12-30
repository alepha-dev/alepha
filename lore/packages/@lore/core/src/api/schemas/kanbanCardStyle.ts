/**
 * How a project's Kanban board draws its cards (`projects.kanbanCardStyle`):
 *
 * - `compact`: one line per fact. The default, stored as no value.
 * - `clean`: the title on up to two lines, the priority as the card's left
 *   edge, the details in a quiet footer.
 */
export const KANBAN_CARD_STYLES = ["compact", "clean"] as const;

export type KanbanCardStyle = (typeof KANBAN_CARD_STYLES)[number];

export const KANBAN_CARD_STYLE_DEFAULT: KanbanCardStyle = "compact";
