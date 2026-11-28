import type { AgentAvatarShape } from "@openbot/contracts/agent-berry-avatar";

export interface BerryShapeGeometry {
  d: string;
  eyes: { y: number; dx: number; s: number };
  stem: readonly [x: number, y: number];
}

type Point = [number, number];

const fixed = (value: number) => +value.toFixed(2);

function pointAt(points: readonly Point[], index: number): Point {
  const point = points[((index % points.length) + points.length) % points.length];
  if (!point) throw new Error("A berry outline needs points.");
  return point;
}

function counterClockwise(points: Point[]): Point[] {
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const [x1, y1] = pointAt(points, index);
    const [x2, y2] = pointAt(points, index + 1);
    area += x1 * y2 - x2 * y1;
  }
  return area > 0 ? [...points].reverse() : points;
}

function roundPoly(input: Point[], radius: number): string {
  const points = counterClockwise(input);
  let d = "";
  for (let index = 0; index < points.length; index += 1) {
    const point = pointAt(points, index);
    const before = pointAt(points, index - 1);
    const after = pointAt(points, index + 1);
    const toBefore = Math.hypot(before[0] - point[0], before[1] - point[1]);
    const toAfter = Math.hypot(after[0] - point[0], after[1] - point[1]);
    const radiusBefore = Math.min(radius, toBefore / 2);
    const radiusAfter = Math.min(radius, toAfter / 2);
    const start: Point = [
      point[0] + ((before[0] - point[0]) * radiusBefore) / toBefore,
      point[1] + ((before[1] - point[1]) * radiusBefore) / toBefore,
    ];
    const end: Point = [
      point[0] + ((after[0] - point[0]) * radiusAfter) / toAfter,
      point[1] + ((after[1] - point[1]) * radiusAfter) / toAfter,
    ];
    d += `${index === 0 ? "M" : "L"}${fixed(start[0])} ${fixed(start[1])}Q${fixed(point[0])} ${fixed(point[1])} ${fixed(end[0])} ${fixed(end[1])}`;
  }
  return `${d}Z`;
}

function smooth(input: Point[]): string {
  const points = counterClockwise(input);
  const first = pointAt(points, 0);
  let d = `M${fixed(first[0])} ${fixed(first[1])}`;
  for (let index = 0; index < points.length; index += 1) {
    const p0 = pointAt(points, index - 1);
    const p1 = pointAt(points, index);
    const p2 = pointAt(points, index + 1);
    const p3 = pointAt(points, index + 2);
    const c1: Point = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: Point = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${fixed(c1[0])} ${fixed(c1[1])} ${fixed(c2[0])} ${fixed(c2[1])} ${fixed(p2[0])} ${fixed(p2[1])}`;
  }
  return `${d}Z`;
}

const curve = (fn: (t: number) => Point, steps = 48) =>
  smooth(Array.from({ length: steps }, (_, index) => fn((index / steps) * Math.PI * 2)));

const circle = (cx: number, cy: number, r: number) =>
  `M${fixed(cx - r)} ${fixed(cy)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;

const hole = (cx: number, cy: number, r: number) =>
  `M${fixed(cx - r)} ${fixed(cy)}a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0Z`;

const rect = (x: number, y: number, w: number, h: number, r: number) =>
  roundPoly(
    [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ],
    r,
  );

const ring = (count: number, radius: number, cx: number, cy: number, rotation = -Math.PI / 2): Point[] =>
  Array.from({ length: count }, (_, index) => {
    const angle = rotation + (index / count) * Math.PI * 2;
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
  });

const starPoints = (points: number, outer: number, inner: number, cx: number, cy: number): Point[] =>
  Array.from({ length: points * 2 }, (_, index) => {
    const angle = -Math.PI / 2 + (index * Math.PI) / points;
    const radius = index % 2 ? inner : outer;
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
  });

function gearPoints(teeth: number, outer: number, inner: number, cx: number, cy: number): Point[] {
  const points: Point[] = [];
  const offsets: readonly (readonly [number, number])[] = [
    [-0.45, inner],
    [-0.27, outer],
    [0.27, outer],
    [0.45, inner],
  ];
  for (let index = 0; index < teeth; index += 1) {
    const angle = -Math.PI / 2 + (index / teeth) * Math.PI * 2;
    for (const [offset, radius] of offsets) {
      points.push([cx + radius * Math.cos(angle + offset), cy + radius * Math.sin(angle + offset)]);
    }
  }
  return points;
}

const eyes = (y = 50, dx = 11, s = 1) => ({ y, dx, s });

type Lobe = readonly [x: number, y: number, radius: number];

const MARION_LOBES: readonly Lobe[] = [
  [33, 35, 19],
  [62, 34, 20],
  [25, 53, 18],
  [71, 51, 18],
  [45, 54, 24],
  [33, 69, 17],
  [59, 70, 18],
  [46, 81, 15],
];

function lobeTop(lobes: readonly Lobe[], x = 49): readonly [number, number] {
  const tops = lobes
    .filter(([cx, , r]) => Math.abs(x - cx) < r)
    .map(([cx, cy, r]) => cy - Math.sqrt(r * r - (x - cx) ** 2));
  return [x, Math.min(...tops)];
}

export const BERRY_AVATAR_GEOMETRY: Readonly<Record<AgentAvatarShape, BerryShapeGeometry>> = {
  marionberry: {
    d: MARION_LOBES.map(([x, y, r]) => circle(x, y, r)).join(""),
    eyes: { y: 53, dx: 12.5, s: 0.9 },
    stem: lobeTop(MARION_LOBES),
  },
  blueberry: { d: circle(50, 55, 34), eyes: { y: 53, dx: 12.5, s: 0.9 }, stem: [49, 21] },
  funkyberry: {
    d: "M49 14C63 13 72 23 72 35C72 40 70 44 67 47C70 55 70 63 68 66C80 65 89 74 89 84C89 95 80 99 70 98C62 98 55 94 51 89C46 96 36 100 27 97C16 94 11 86 14 77C17 68 27 64 36 66C33 57 35 47 38 42C31 35 32 25 39 19C42 16 45 15 49 14Z",
    eyes: { y: 52, dx: 8.5, s: 0.76 },
    stem: [50, 14],
  },
  star: { d: roundPoly(starPoints(5, 48, 26, 50, 55), 7), eyes: eyes(56, 8.5, 0.85), stem: [50, 11] },
  heart: {
    d: curve((t) => {
      const x = 16 * Math.sin(t) ** 3;
      const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
      return [50 + 2.7 * x, 43 - 2.7 * y];
    }, 72),
    eyes: eyes(44, 11),
    stem: [50, 30],
  },
  cloud: {
    d: circle(27, 60, 18) + circle(48, 44, 24) + circle(72, 56, 20) + rect(12, 58, 78, 26, 13),
    eyes: eyes(60),
    stem: [48, 20],
  },
  ghost: {
    d: "M86 46A36 36 0 0 0 14 46V84Q23 100 32 84Q41 100 50 84Q59 100 68 84Q77 100 86 84Z",
    eyes: eyes(46, 12),
    stem: [50, 10],
  },
  rocket: {
    d:
      "M50 4C30 18 26 42 28 66L28 78L72 78L72 66C74 42 70 18 50 4Z" +
      roundPoly(
        [
          [31, 48],
          [9, 78],
          [9, 91],
          [34, 84],
        ],
        3,
      ) +
      roundPoly(
        [
          [69, 48],
          [91, 78],
          [91, 91],
          [66, 84],
        ],
        3,
      ) +
      roundPoly(
        [
          [38, 76],
          [62, 76],
          [50, 97],
        ],
        5,
      ),
    eyes: eyes(46, 9, 0.9),
    stem: [50, 5],
  },
  cat: {
    d:
      circle(50, 58, 35) +
      roundPoly(
        [
          [12, 8],
          [47, 27],
          [16, 58],
        ],
        5,
      ) +
      roundPoly(
        [
          [88, 8],
          [53, 27],
          [84, 58],
        ],
        5,
      ),
    eyes: eyes(60, 14),
    stem: [50, 23],
  },
  bunny: {
    d: circle(50, 64, 31) + rect(27, 3, 16, 48, 8) + rect(57, 3, 16, 48, 8),
    eyes: eyes(64, 12),
    stem: [50, 33],
  },
  mushroom: {
    d:
      "M92 58A42 38 0 0 0 8 58Q8 66 16 66L84 66Q92 66 92 58Z" +
      rect(34, 60, 32, 32, 12) +
      hole(50, 29, 4) +
      hole(23, 47, 5) +
      hole(77, 47, 5),
    eyes: eyes(47, 13, 0.85),
    stem: [50, 20],
  },
  cactus: {
    d:
      rect(34, 8, 32, 84, 16) +
      rect(10, 46, 34, 16, 8) +
      rect(10, 26, 16, 36, 8) +
      rect(56, 54, 34, 16, 8) +
      rect(74, 34, 16, 36, 8),
    eyes: eyes(34, 8.5, 0.8),
    stem: [50, 8],
  },
  robot: {
    d:
      rect(14, 28, 72, 62, 16) +
      rect(46, 12, 8, 20, 4) +
      circle(50, 11, 6) +
      rect(5, 48, 12, 24, 5) +
      rect(83, 48, 12, 24, 5),
    eyes: eyes(55, 15),
    stem: [50, 5],
  },
  chip: {
    d:
      rect(20, 20, 60, 60, 10) +
      [30, 46, 62]
        .map((x) => rect(x, 6, 8, 18, 3) + rect(x, 76, 8, 18, 3) + rect(6, x, 18, 8, 3) + rect(76, x, 18, 8, 3))
        .join(""),
    eyes: eyes(50, 11),
    stem: [50, 6],
  },
  gear: { d: roundPoly(gearPoints(6, 46, 35, 50, 50), 3), eyes: eyes(50, 12), stem: [50, 6] },
  sun: { d: roundPoly(starPoints(12, 48, 31, 50, 50), 2.5), eyes: eyes(50, 11), stem: [50, 3] },
  flower: {
    d:
      ring(6, 30, 50, 50)
        .map(([x, y]) => circle(x, y, 14))
        .join("") + circle(50, 50, 22),
    eyes: eyes(50, 10),
    stem: [50, 6],
  },
  gem: {
    d: roundPoly(
      [
        [28, 14],
        [72, 14],
        [93, 38],
        [50, 90],
        [7, 38],
      ],
      6,
    ),
    eyes: eyes(40, 11, 0.9),
    stem: [50, 14],
  },
  pyramid: {
    d: roundPoly(
      [
        [50, 8],
        [93, 86],
        [7, 86],
      ],
      10,
    ),
    eyes: eyes(67, 10, 0.85),
    stem: [50, 10],
  },
  drop: {
    d: curve((t) => [50 + 46 * Math.sin(t) * Math.sin(t / 2), 52 - 42 * Math.cos(t)], 56),
    eyes: eyes(62, 11),
    stem: [50, 10],
  },
  bubble: {
    d:
      rect(8, 10, 84, 62, 24) +
      roundPoly(
        [
          [20, 62],
          [48, 62],
          [16, 92],
        ],
        4,
      ),
    eyes: eyes(41, 13),
    stem: [50, 10],
  },
  capsule: { d: rect(26, 5, 48, 90, 24), eyes: eyes(40, 10), stem: [50, 5] },
  ufo: {
    d: `M74 56A24 24 0 0 0 26 56Z${curve((t) => [50 + 45 * Math.cos(t), 68 + 19 * Math.sin(t)])}`,
    eyes: eyes(66, 16, 0.8),
    stem: [50, 32],
  },
  plus: { d: rect(33, 6, 34, 88, 13) + rect(6, 33, 88, 34, 13), eyes: eyes(50, 10, 0.95), stem: [50, 6] },
};
