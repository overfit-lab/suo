import { memo } from "react";
function makeIsland(
  seed: number,
  baseline: number,
  left: number,
  right: number,
  height: number,
  color: string,
  treeSize: number,
) {
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const phase = seed % 2;
  const ridge = (x: number) => {
    const t = (x - left) / (right - left);
    return (
      Math.sin(t * Math.PI) ** 0.83 *
      (0.72 +
        0.22 * Math.sin(7 * t + phase) +
        0.11 * Math.cos(11 * t) +
        0.04 * Math.sin(24 * t))
    );
  };
  const points: number[] = [];
  let trees = "";
  let path = `M${left},${baseline}`;
  for (let x = left; x < right; x += 1) {
    const y = baseline - Math.max(0, height * ridge(x));
    points.push(y);
    path += `L${x},${(y - random() * 0.9).toFixed(1)}`;
  }
  for (let x = left; x < right; x += 0.6 + random() * 1.2) {
    const y = points[Math.floor(x - left)] + 2;
    const size =
      treeSize * (0.15 + random() ** 2.6) * Math.min(1, (baseline - y) / 10);
    if (size < 1) continue;
    const tree = (dx: number, dy: number) =>
      `${(x + dx * size).toFixed(1)},${(y + dy * size).toFixed(1)}`;
    trees += `M${tree(0, -1)}`;
    for (let level = 1; level <= 5; level++) {
      trees += `L${tree(-0.03 * level, -1 + 0.19 * level)} ${tree(-0.01 * level, -1 + 0.15 * level)}`;
    }
    trees += `L${tree(-0.12, 0)} ${tree(0.12, 0)}`;
    for (let level = 5; level > 0; level--) {
      trees += `L${tree(0.01 * level, -1 + 0.15 * level)} ${tree(0.03 * level, -1 + 0.19 * level)}`;
    }
    trees += "Z";
  }
  return (
    <path key={left} d={path + `L${right},${baseline}Z` + trees} fill={color} />
  );
}
export const Landscape = memo(function Landscape() {
  return (
    <svg
      className="landscape"
      role="img"
      aria-label="清晨的山林、日光与湖上一叶小舟"
      width="374"
      height="146"
      viewBox="0 0 374 146"
    >
      <defs>
        <linearGradient id="sun" x2="0" y2="1">
          <stop stopColor="#f39956" />
          <stop offset="1" stopColor="#fbd8a2" />
        </linearGradient>
        <linearGradient id="lake" x2="0" y2="1">
          <stop stopColor="#95b8a7" stopOpacity=".48" />
          <stop offset="1" stopColor="#8bb4a6" stopOpacity="0" />
        </linearGradient>
        <filter id="grain">
          <feTurbulence
            type="fractalNoise"
            baseFrequency=".65"
            numOctaves="3"
            stitchTiles="stitch"
          />
        </filter>
        <mask id="clip">
          <path d="M0 0h374v146H0z" fill="url(#fade)" />
        </mask>
        <linearGradient id="fade">
          <stop stopColor="black" />
          <stop offset=".18" stopColor="white" />
          <stop offset=".81" stopColor="white" />
          <stop offset="1" stopColor="black" />
        </linearGradient>
      </defs>
      <g mask="url(#clip)">
        <circle cx="217" cy="50" r="26" fill="url(#sun)" />
        <path
          d="M24 86 Q50 78 75 65L110 48 120 50 131 44 158 29 170 35 182 46 198 48 220 62 236 66 269 77 337 84V97H24Z"
          fill="#d4ded6"
        />
        <path
          d="M30 97L51 80 68 73 93 62 113 52 128 54 147 68 170 71 207 94 247 108H30Z"
          fill="#a3bcad"
        />
        <path
          d="M117 100L148 81 171 73 188 71 218 61 246 56 257 49 275 53 297 67 355 91V103Z"
          fill="#b8cdbf"
        />
        {makeIsland(20, 100, 123, 360, 43, "#7fa596", 8)}
        {makeIsland(90, 101, 2, 216, 41, "#668d80", 13)}
        <path
          d="M0 99H374L303 122 261 128 247 137 135 135 18 114Z"
          fill="url(#lake)"
        />
        {makeIsland(17, 106, 211, 382, 37, "#3f7366", 18)}
        {makeIsland(49, 109, -9, 158, 30, "#285c53", 26)}
        <g strokeWidth=".8" strokeLinecap="round">
          {Array.from({ length: 76 }, (_, i) => {
            const x = 26 + ((i * 67) % 302);
            return (
              <path
                key={i}
                stroke={i % 4 ? "#447666" : "#fff"}
                opacity={i % 4 ? ".3" : ".85"}
                d={`M${x} ${110 + ((i * 53) % 24)}h${4 + (i % 21)}`}
              />
            );
          })}
        </g>
        <path
          d="M154 15h-26m46 31h-63m55-2h-13m76-4h65m-61 3h31m-126 23H65m158 58h-35"
          stroke="var(--surface)"
          opacity=".82"
          strokeWidth="1.7"
        />
        <path
          d="M169 116q6 2 30 0l-4 3h-22zM182 114l2-6 3 7M183 108l2-3 2 3"
          fill="#234c47"
        />
        <path d="M185 111l11 11" stroke="#234c47" />
        <g
          stroke="#30574f"
          strokeWidth="1.15"
          strokeLinecap="round"
          fill="none"
        >
          <path d="M113 29q4-1 7 2 1-4 5-5M132 17q3 0 5 2 2-3 5-3M96 36q3-1 5 1 1-3 4-3" />
        </g>
        <path
          filter="url(#grain)"
          opacity=".18"
          d="M0 0h374v130H0z"
          style={{ mixBlendMode: "multiply" }}
        />
      </g>
    </svg>
  );
});
