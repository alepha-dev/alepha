/**
 * The primitives an MCP Apps view can use: the ones that reach neither the
 * router, the server nor the container, so a view that renders a `Button`
 * ships a button and no application.
 *
 * Same components as the package root, under the same names. `Button` has no
 * `href` here: a view opens a link through its host, with `openLink` of
 * `useMcpApp()`. Import `@alepha/ui/view.css` with them, never
 * `@alepha/ui/styles.css`, which carries the fonts and every component's
 * classes.
 *
 * @module alepha.ui.view
 */

export {
  Alert,
  type AlertProps,
  AlertAction,
  type AlertActionProps,
  AlertDescription,
  type AlertDescriptionProps,
  AlertTitle,
  type AlertTitleProps,
} from "../core/Alert.tsx";
export {
  Badge,
  type BadgeProps,
  type BadgeTone,
  badgeVariants,
} from "../core/Badge.tsx";
export {
  ButtonBase as Button,
  type ButtonBaseProps as ButtonProps,
  type ButtonIntent,
  type ButtonVariant,
  buttonVariants,
} from "../core/ButtonBase.tsx";
export {
  ButtonGroup,
  type ButtonGroupProps,
  ButtonGroupSeparator,
  type ButtonGroupSeparatorProps,
  ButtonGroupText,
  type ButtonGroupTextProps,
  buttonGroupVariants,
} from "../core/ButtonGroup.tsx";
export {
  Card,
  type CardProps,
  CardAction,
  type CardActionProps,
  CardContent,
  type CardContentProps,
  CardDescription,
  type CardDescriptionProps,
  CardFooter,
  type CardFooterProps,
  CardHeader,
  type CardHeaderProps,
  CardTitle,
  type CardTitleProps,
} from "../core/Card.tsx";
export { Checkbox, type CheckboxProps } from "../core/Checkbox.tsx";
export {
  Collapsible,
  type CollapsibleProps,
  CollapsiblePanel,
  type CollapsiblePanelProps,
  CollapsibleTrigger,
  type CollapsibleTriggerProps,
} from "../core/Collapsible.tsx";
export {
  Empty,
  type EmptyProps,
  EmptyContent,
  type EmptyContentProps,
  EmptyDescription,
  type EmptyDescriptionProps,
  EmptyHeader,
  type EmptyHeaderProps,
  EmptyMedia,
  type EmptyMediaProps,
  EmptyTitle,
  type EmptyTitleProps,
} from "../core/Empty.tsx";
export { Highlight, type HighlightProps } from "../core/Highlight.tsx";
export { Input, type InputProps } from "../core/Input.tsx";
export {
  Kbd,
  type KbdProps,
  KbdGroup,
  type KbdGroupProps,
} from "../core/Kbd.tsx";
export { Label, type LabelProps } from "../core/Label.tsx";
export {
  Progress,
  type ProgressProps,
  ProgressIndicator,
  type ProgressIndicatorProps,
  ProgressLabel,
  type ProgressLabelProps,
  ProgressTrack,
  type ProgressTrackProps,
  ProgressValue,
  type ProgressValueProps,
} from "../core/Progress.tsx";
export {
  Segmented,
  type SegmentedOption,
  type SegmentedProps,
} from "../core/Segmented.tsx";
export { Separator, type SeparatorProps } from "../core/Separator.tsx";
export { Skeleton, type SkeletonProps } from "../core/Skeleton.tsx";
export { Spinner, type SpinnerProps } from "../core/Spinner.tsx";
export { Switch, type SwitchProps } from "../core/Switch.tsx";
export {
  Table,
  type TableProps,
  TableBody,
  type TableBodyProps,
  TableCaption,
  type TableCaptionProps,
  TableCell,
  type TableCellProps,
  TableFooter,
  type TableFooterProps,
  TableHead,
  type TableHeadProps,
  TableHeader,
  type TableHeaderProps,
  TableRow,
  type TableRowProps,
} from "../core/Table.tsx";
export {
  TextLink,
  type TextLinkProps,
  textLinkClassName,
  textLinkUnderlineClassName,
} from "../core/TextLink.tsx";
export { Textarea, type TextareaProps } from "../core/Textarea.tsx";
export {
  Tooltip,
  type TooltipProps,
  TooltipContent,
  type TooltipContentProps,
  TooltipProvider,
  type TooltipProviderProps,
  TooltipTrigger,
  type TooltipTriggerProps,
} from "../core/Tooltip.tsx";
export { cn } from "../core/utils.ts";
