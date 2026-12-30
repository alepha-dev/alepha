import { Pen } from "lucide-react";

/**
 * The pen. Its nib is its bottom left corner.
 */
const LorePenMark = () => (
  <Pen
    aria-hidden="true"
    className="fill-card text-primary block size-4"
    strokeWidth={2}
  />
);

export default LorePenMark;
