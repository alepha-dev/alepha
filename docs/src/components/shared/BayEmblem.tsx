export interface BayEmblemProps {
  className?: string;
  size?: number;
}

/**
 * Emblem of Alepha Bay: a sloop under sail entering calm water, two more on
 * the horizon. Built like Lore's fairy rather than drawn as an icon: sails
 * that billow under a single light, a planked hull, a stern lantern, and the
 * whole boat mirrored in the water. Monochrome, with the product accent kept
 * for the lights on board.
 */
const BayEmblem = (props: BayEmblemProps) => {
  const size = props.size ?? 140;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 200 200"
      width={size}
      height={size}
      shapeRendering="geometricPrecision"
      role="img"
      aria-label="Alepha Bay"
      className={`eco-emblem eco-emblem-bay${props.className ? ` ${props.className}` : ""}`}
    >
      <defs>
        <radialGradient id="bay-aura" cx="50%" cy="50%" r="50%">
          <stop
            offset="0%"
            stopColor="var(--emblem-aura)"
            stopOpacity="var(--emblem-aura-opacity)"
          />
          <stop
            offset="60%"
            stopColor="var(--emblem-aura)"
            stopOpacity="0.04"
          />
          <stop offset="100%" stopColor="var(--emblem-aura)" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="bay-glow" cx="50%" cy="50%" r="50%">
          <stop
            offset="0%"
            stopColor="var(--emblem-accent)"
            stopOpacity="0.95"
          />
          <stop
            offset="40%"
            stopColor="var(--emblem-accent)"
            stopOpacity="0.35"
          />
          <stop
            offset="100%"
            stopColor="var(--emblem-accent)"
            stopOpacity="0"
          />
        </radialGradient>
        {/* A sail is a curved surface: lit along its belly, shaded at both edges */}
        <linearGradient id="bay-main" x1="0" y1="0.6" x2="1" y2="0.4">
          <stop offset="0%" stopColor="var(--emblem-t3)" />
          <stop offset="38%" stopColor="var(--emblem-t1)" />
          <stop offset="100%" stopColor="var(--emblem-t2)" />
        </linearGradient>
        <linearGradient id="bay-jib" x1="0" y1="0.4" x2="1" y2="0.7">
          <stop offset="0%" stopColor="var(--emblem-t2)" />
          <stop offset="34%" stopColor="var(--emblem-t1)" />
          <stop offset="100%" stopColor="var(--emblem-t3)" />
        </linearGradient>
        <linearGradient id="bay-hull" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--emblem-t3)" />
          <stop offset="100%" stopColor="var(--emblem-t4)" />
        </linearGradient>
        <linearGradient id="bay-cabin" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="var(--emblem-t1)" />
          <stop offset="100%" stopColor="var(--emblem-t3)" />
        </linearGradient>
        <linearGradient
          id="bay-horizon"
          gradientUnits="userSpaceOnUse"
          x1="12"
          y1="0"
          x2="188"
          y2="0"
        >
          <stop offset="0%" stopColor="var(--emblem-stroke)" stopOpacity="0" />
          <stop
            offset="22%"
            stopColor="var(--emblem-stroke)"
            stopOpacity="0.3"
          />
          <stop
            offset="78%"
            stopColor="var(--emblem-stroke)"
            stopOpacity="0.3"
          />
          <stop
            offset="100%"
            stopColor="var(--emblem-stroke)"
            stopOpacity="0"
          />
        </linearGradient>
        <linearGradient
          id="bay-fade-ramp"
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="142"
          x2="0"
          y2="186"
        >
          <stop offset="0%" stopColor="#fff" stopOpacity="0.5" />
          <stop offset="100%" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <mask
          id="bay-fade"
          maskUnits="userSpaceOnUse"
          x="0"
          y="142"
          width="200"
          height="58"
        >
          <rect
            x="0"
            y="142"
            width="200"
            height="58"
            fill="url(#bay-fade-ramp)"
          />
        </mask>
        <filter id="bay-soft" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="2.4" />
        </filter>
        <filter id="bay-ripple" x="-10%" y="-10%" width="120%" height="120%">
          <feGaussianBlur stdDeviation="0.9 0.35" />
        </filter>
      </defs>

      <circle cx="100" cy="100" r="96" fill="url(#bay-aura)" />

      {/* Horizon */}
      <path d="M 12 131 H 188" stroke="url(#bay-horizon)" strokeWidth="0.8" />

      {/* Far vessel, port side */}
      <g
        className="emblem-ship-left"
        opacity="0.62"
        stroke="var(--emblem-stroke)"
        strokeWidth="0.7"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <path d="M 41 128 V 110.5" strokeWidth="0.9" />
        <path
          d="M 40.2 112.5 L 40.2 126.6 L 32.4 127 Q 34.4 118.6 40.2 112.5 Z"
          fill="url(#bay-main)"
        />
        <path
          d="M 42 114 Q 47 120.6 50.4 126.9 L 42.4 126.6 Z"
          fill="url(#bay-jib)"
        />
        <path
          d="M 31 128 L 51.5 128 L 48 131.6 L 34 131.6 Z"
          fill="url(#bay-hull)"
        />
        <path d="M 34 134 H 47 M 37 136.4 H 44" strokeOpacity="0.4" />
      </g>

      {/* Far vessel, starboard side */}
      <g
        className="emblem-ship-right"
        opacity="0.72"
        stroke="var(--emblem-stroke)"
        strokeWidth="0.75"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <path d="M 174.6 130 V 110" strokeWidth="1" />
        <path
          d="M 173.7 112.4 L 173.7 128.6 L 165 129 Q 167.2 119.6 173.7 112.4 Z"
          fill="url(#bay-main)"
        />
        <path
          d="M 175.6 114 Q 181.4 121.4 185 128.9 L 176 128.6 Z"
          fill="url(#bay-jib)"
        />
        <path
          d="M 163.6 130 L 186 130 L 182.2 134.2 L 167 134.2 Z"
          fill="url(#bay-hull)"
        />
        <path d="M 167 136.8 H 182 M 170.4 139.4 H 178.6" strokeOpacity="0.4" />
      </g>

      {/* The lead boat, mirrored in the water */}
      <g mask="url(#bay-fade)" filter="url(#bay-ripple)">
        <g transform="translate(0 284) scale(1 -1)">
          <use href="#bay-lead" />
        </g>
      </g>

      {/* Shadow where the hull meets the water */}
      <ellipse
        cx="100"
        cy="143.6"
        rx="46"
        ry="3.4"
        fill="var(--emblem-shadow)"
        filter="url(#bay-soft)"
      />

      <g
        id="bay-lead"
        className="emblem-ship-lead"
        stroke="var(--emblem-stroke)"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        {/* Standing rigging */}
        <path
          d="M 104 37 L 57 123.6 M 104 37 L 159 116.6"
          fill="none"
          strokeWidth="0.55"
          strokeOpacity="0.6"
        />

        {/* Mainsail */}
        <path
          d="M 103 42 L 103 114.5 L 65 118.2 Q 72 80 103 42 Z"
          fill="url(#bay-main)"
          fillOpacity="0.95"
          strokeWidth="1.3"
        />
        <g fill="none" strokeWidth="0.6" strokeOpacity="0.32">
          <path d="M 103 60 Q 96 62.8 90 61.6" />
          <path d="M 103 78 Q 90 81.8 79 79.6" />
          <path d="M 103 96 Q 86 100.4 71.2 97.6" />
        </g>
        <g strokeOpacity="0.75">
          <path
            d="M 98 56 L 92 70 L 92 90 L 82 104"
            fill="none"
            strokeWidth="0.75"
          />
          <circle
            cx="98"
            cy="56"
            r="1.5"
            fill="var(--emblem-stroke)"
            stroke="none"
          />
          <circle
            cx="82"
            cy="104"
            r="1.2"
            fill="var(--emblem-stroke)"
            stroke="none"
          />
        </g>

        {/* Jib */}
        <path
          d="M 106 46 Q 134 78 158 117 L 110 115 Q 116 80 106 46 Z"
          fill="url(#bay-jib)"
          fillOpacity="0.95"
          strokeWidth="1.3"
        />
        <g fill="none" strokeWidth="0.6" strokeOpacity="0.32">
          <path d="M 110.6 64 Q 115 66.6 119.8 64.4" />
          <path d="M 112.6 82 Q 123 85.8 134.4 82.6" />
          <path d="M 112 100 Q 129 104.8 146.8 100.6" />
        </g>
        <g strokeOpacity="0.75">
          <path
            d="M 116 74 L 122 86 L 122 99 L 133 108"
            fill="none"
            strokeWidth="0.75"
          />
          <circle
            cx="116"
            cy="74"
            r="1.4"
            fill="var(--emblem-stroke)"
            stroke="none"
          />
          <circle
            cx="133"
            cy="108"
            r="1.2"
            fill="var(--emblem-stroke)"
            stroke="none"
          />
        </g>

        {/* Spars */}
        <path d="M 104 127 V 36" strokeWidth="1.9" />
        <path
          d="M 103.5 124 V 40"
          stroke="var(--emblem-glint)"
          strokeWidth="0.5"
          strokeOpacity="0.55"
        />
        <path d="M 104 116 L 64 119.6" strokeWidth="1.5" />
        <path d="M 147 120.4 L 159 116.6" strokeWidth="1.4" />
        <path
          d="M 104 35.6 Q 111 32.6 118 36.4 Q 111 37.6 104 40.6 Z"
          fill="var(--emblem-accent)"
          strokeWidth="0.7"
        />

        {/* Deckhouse */}
        <path
          d="M 75.6 126.3 L 77.6 117.8 Q 87.5 116.2 97 117.8 L 98 126.4 Z"
          fill="url(#bay-cabin)"
          strokeWidth="1"
        />
        <g className="emblem-core" stroke="none" fill="var(--emblem-accent)">
          <rect x="80.2" y="119.8" width="5.2" height="3.3" rx="0.9" />
          <rect x="88.2" y="119.8" width="5.2" height="3.3" rx="0.9" />
        </g>

        {/* Hull */}
        <path
          d="M 56 124 Q 98 131 150 119 Q 146 133 132 142 L 70 142 Q 58 139 56 124 Z"
          fill="url(#bay-hull)"
          strokeWidth="1.4"
        />
        <path
          d="M 56 124 Q 98 131 150 119 L 148.4 122.8 Q 98 134.6 57.2 127.8 Z"
          fill="var(--emblem-t2)"
          strokeWidth="0.7"
        />
        <path
          d="M 60.4 131 Q 98 137.4 144.4 126.6"
          fill="none"
          stroke="var(--emblem-glint)"
          strokeWidth="0.7"
          strokeOpacity="0.5"
        />
        <path
          d="M 62.4 135 Q 99 140.6 140.6 131.4"
          fill="none"
          strokeWidth="0.55"
          strokeOpacity="0.35"
        />
        <g className="emblem-core" stroke="none">
          <circle cx="84" cy="133.3" r="3.6" fill="url(#bay-glow)" />
          <circle cx="100" cy="133.9" r="3.6" fill="url(#bay-glow)" />
          <circle cx="116" cy="132.7" r="3.6" fill="url(#bay-glow)" />
          <circle cx="84" cy="133.3" r="1.25" fill="var(--emblem-accent)" />
          <circle cx="100" cy="133.9" r="1.25" fill="var(--emblem-accent)" />
          <circle cx="116" cy="132.7" r="1.25" fill="var(--emblem-accent)" />
        </g>

        {/* Stern lantern */}
        <path d="M 58.4 124.2 V 117.6" strokeWidth="1" />
        <g className="emblem-core" stroke="none">
          <circle cx="58.4" cy="116" r="8" fill="url(#bay-glow)" />
          <circle cx="58.4" cy="116" r="2" fill="var(--emblem-accent)" />
          <circle cx="57.8" cy="115.4" r="0.7" fill="var(--emblem-glint)" />
        </g>
      </g>

      {/* Water: the bow wave, then ripples thinning out toward the viewer */}
      <g
        className="emblem-bay-waves"
        fill="none"
        stroke="var(--emblem-stroke)"
        strokeLinecap="round"
      >
        <path
          d="M 20 142 Q 31 140.2 42 142 T 64 142"
          strokeOpacity="0.55"
          strokeWidth="1.1"
        />
        <path
          d="M 128 143.4 Q 137 138.8 147 142.6 Q 158 140.4 168 142 T 184 142"
          strokeOpacity="0.6"
          strokeWidth="1.1"
        />
        <path
          d="M 64 142.6 Q 82 144.6 100 143.6 T 130 143.2"
          strokeOpacity="0.35"
          strokeWidth="0.9"
        />
        <path
          d="M 38 151.5 Q 54 149.5 70 151.5 T 102 151.5 T 134 151.5 T 164 151.5"
          strokeOpacity="0.36"
          strokeWidth="0.9"
        />
        <path
          d="M 60 160.5 Q 74 158.9 88 160.5 T 116 160.5 T 142 160.5"
          strokeOpacity="0.24"
          strokeWidth="0.8"
        />
        <path
          d="M 82 169 Q 91 168 100 169 T 118 169"
          strokeOpacity="0.15"
          strokeWidth="0.7"
        />
      </g>

      <g className="emblem-motes" fill="var(--emblem-node)">
        <circle cx="62" cy="52" r="1.2" className="emblem-mote-a" />
        <circle cx="140" cy="48" r="1.3" className="emblem-mote-b" />
        <circle cx="36" cy="88" r="0.9" className="emblem-mote-c" />
        <circle cx="166" cy="78" r="1" className="emblem-mote-a" />
        <circle cx="84" cy="30" r="0.85" className="emblem-mote-c" />
        <circle cx="150" cy="96" r="0.95" className="emblem-mote-b" />
      </g>
    </svg>
  );
};

export default BayEmblem;
