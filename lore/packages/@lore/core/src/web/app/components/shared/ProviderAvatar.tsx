import { cn } from "@alepha/ui";
import { Cloud } from "lucide-react";
import type { ReactNode } from "react";

export interface ProviderAvatarProps {
  /**
   * The account provider, by the id an account records (`cloudflare`).
   * Absent or unknown, the generic cloud.
   */
  provider?: string;
  /**
   * Size and shape: `size-6` by default, the agent avatars' size in the
   * Accounts table, so the column lines up.
   */
  className?: string;
}

/**
 * A non-agent account provider's picture: its mark on the same rounded
 * square {@link AgentAvatar} draws an agent in, and the generic cloud for a
 * provider with no known mark. Written out here, not fetched, so an avatar
 * costs no request.
 */
export const ProviderAvatar = (props: ProviderAvatarProps) => {
  const known =
    props.provider && Object.hasOwn(PROVIDER_ICONS, props.provider)
      ? PROVIDER_ICONS[props.provider]
      : undefined;
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-[9px]",
        known ? known.box : "text-muted-foreground",
        props.className ?? "size-6",
      )}
      data-testid="provider-avatar"
      data-provider={known ? props.provider : "unknown"}
    >
      {known ? (
        <svg
          viewBox="0 0 24 24"
          className="size-[80%]"
          aria-hidden="true"
          data-testid="provider-avatar-icon"
        >
          {known.icon}
        </svg>
      ) : (
        <Cloud className="size-[85%]" aria-hidden="true" />
      )}
    </span>
  );
};

/**
 * Each provider with a mark of its own. Cloudflare's is its cloud logo
 * mark, its larger cloud in Cloudflare orange and the smaller in its light
 * orange, on white with a hairline so it reads in the dark theme too.
 * GitHub's is the Invertocat, white on GitHub's near-black with a light
 * hairline so the box keeps its edge on a dark page; GitLab's is the
 * tanuki in GitLab orange, on white like Cloudflare's (#Q5263).
 */
const PROVIDER_ICONS: Record<string, { box: string; icon: ReactNode }> = {
  cloudflare: {
    box: "bg-white ring-1 ring-black/10 ring-inset",
    icon: (
      <>
        <path
          d="M16.5088 16.8447c.1475-.5068.0908-.9707-.1553-1.3154-.2246-.3164-.6045-.499-1.0615-.5205l-8.6592-.1123a.1559.1559 0 0 1-.1333-.0713c-.0283-.042-.0351-.0986-.021-.1553.0278-.084.1123-.1484.2036-.1562l8.7359-.1123c1.0351-.0489 2.1601-.8868 2.5537-1.9136l.499-1.3013c.0215-.0561.0293-.1128.0147-.168-.5625-2.5463-2.835-4.4453-5.5499-4.4453-2.5039 0-4.6284 1.6177-5.3876 3.8614-.4927-.3658-1.1187-.5625-1.794-.499-1.2026.119-2.1665 1.083-2.2861 2.2856-.0283.31-.0069.6128.0635.894C1.5683 13.171 0 14.7754 0 16.752c0 .1748.0142.3515.0352.5273.0141.083.0844.1475.1689.1475h15.9814c.0909 0 .1758-.0645.2032-.1553l.12-.4268z"
          fill="#f38020"
        />
        <path
          d="M19.2656 11.2813c-.0771 0-.1611 0-.2383.0112-.0566 0-.1054.0415-.127.0976l-.3378 1.1744c-.1475.5068-.0918.9707.1543 1.3164.2256.3164.6055.498 1.0625.5195l1.8437.1133c.0557 0 .1055.0263.1329.0703.0283.043.0351.1074.0214.1562-.0283.084-.1132.1485-.204.1553l-1.921.1123c-1.041.0488-2.1582.8867-2.5527 1.914l-.1406.3585c-.0283.0713.0215.1416.0986.1416h6.5977c.0771 0 .1474-.0489.169-.126.1122-.4082.1757-.837.1757-1.2803 0-2.6025-2.125-4.727-4.7344-4.727"
          fill="#faae40"
        />
      </>
    ),
  },
  github: {
    box: "bg-[#24292f] ring-1 ring-white/15 ring-inset",
    icon: (
      <path
        d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"
        fill="#ffffff"
      />
    ),
  },
  gitlab: {
    box: "bg-white ring-1 ring-black/10 ring-inset",
    icon: (
      <path
        d="m23.6004 9.5927-.0337-.0862L20.3.9814a.851.851 0 0 0-.3362-.405.8748.8748 0 0 0-.9997.0539.8748.8748 0 0 0-.29.4399l-2.2055 6.748H7.5375l-2.2057-6.748a.8573.8573 0 0 0-.29-.4412.8748.8748 0 0 0-.9997-.0537.8585.8585 0 0 0-.3362.4049L.4332 9.5015l-.0325.0862a6.0657 6.0657 0 0 0 2.0119 7.0105l.0113.0087.03.0213 4.976 3.7264 2.462 1.8633 1.4995 1.1321a1.0085 1.0085 0 0 0 1.2197 0l1.4995-1.1321 2.4619-1.8633 5.006-3.7489.0125-.01a6.0682 6.0682 0 0 0 2.0094-7.003z"
        fill="#fc6d26"
      />
    ),
  },
};

export default ProviderAvatar;
