import type { AgentAvatarShape } from "@marion/contracts/agent-berry-avatar";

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
  return smoothClosed(counterClockwise(input));
}

function smoothHole(input: Point[]): string {
  return smoothClosed([...counterClockwise(input)].reverse());
}

function smoothClosed(points: Point[]): string {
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

const starPoints = (points: number, outer: number, inner: number, cx: number, cy: number): Point[] =>
  Array.from({ length: points * 2 }, (_, index) => {
    const angle = -Math.PI / 2 + (index * Math.PI) / points;
    const radius = index % 2 ? inner : outer;
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
  });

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

const RASPBERRY_LOBES: readonly Lobe[] = [
  [29, 30, 15],
  [50, 27, 15],
  [71, 30, 15],
  [20, 49, 14],
  [80, 49, 14],
  [30, 66, 13],
  [50, 68, 14],
  [70, 66, 13],
  [40, 82, 11],
  [60, 82, 11],
  [50, 92, 7],
];

const GRAPE_LOBES: readonly Lobe[] = [
  [28, 30, 13],
  [50, 27, 13],
  [72, 30, 13],
  [24, 52, 13],
  [76, 52, 13],
  [37, 71, 13],
  [63, 71, 13],
  [50, 88, 11],
];

const SEEDS: readonly Point[] = [
  [28, 35],
  [72, 35],
  [50, 30],
  [27, 60],
  [73, 60],
  [40, 72],
  [60, 72],
  [50, 85],
];

const PINEAPPLE_EYES: readonly Point[] = [
  [34, 50],
  [66, 50],
  [38, 80],
  [62, 80],
  [50, 88],
];

const SEEDS_WATERMELON: readonly Point[] = [
  [28, 56],
  [72, 56],
  [50, 64],
  [39, 72],
  [61, 72],
];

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
  strawberry: {
    d:
      smooth([
        [50, 22],
        [66, 17],
        [82, 22],
        [91, 35],
        [87, 54],
        [75, 74],
        [61, 90],
        [50, 96],
        [39, 90],
        [25, 74],
        [13, 54],
        [9, 35],
        [18, 22],
        [34, 17],
      ]) + SEEDS.map(([x, y]) => hole(x, y, 1.9)).join(""),
    eyes: eyes(47, 11, 0.9),
    stem: [50, 18],
  },
  raspberry: {
    d: RASPBERRY_LOBES.map(([x, y, r]) => circle(x, y, r)).join("") + circle(50, 50, 26),
    eyes: eyes(49, 11, 0.85),
    stem: lobeTop(RASPBERRY_LOBES, 50),
  },
  cherry: {
    d:
      circle(33, 67, 25) +
      circle(67, 67, 25) +
      roundPoly(
        [
          [30, 46],
          [36, 46],
          [53, 9],
          [48, 7],
        ],
        2,
      ) +
      roundPoly(
        [
          [64, 46],
          [70, 46],
          [53, 7],
          [48, 9],
        ],
        2,
      ),
    eyes: eyes(66, 10, 0.85),
    stem: [50, 7],
  },
  grapes: {
    d: GRAPE_LOBES.map(([x, y, r]) => circle(x, y, r)).join("") + circle(50, 50, 20),
    eyes: eyes(47, 11, 0.85),
    stem: lobeTop(GRAPE_LOBES, 50),
  },
  apple: {
    d: smooth([
      [50, 30],
      [61, 22],
      [77, 22],
      [90, 36],
      [93, 56],
      [85, 77],
      [71, 91],
      [59, 92],
      [50, 88],
      [41, 92],
      [29, 91],
      [15, 77],
      [7, 56],
      [10, 36],
      [23, 22],
      [39, 22],
    ]),
    eyes: eyes(56, 12),
    stem: [50, 28],
  },
  pear: {
    d: smooth([
      [50, 11],
      [59, 14],
      [64, 25],
      [66, 39],
      [77, 51],
      [85, 68],
      [81, 86],
      [65, 96],
      [50, 97],
      [35, 96],
      [19, 86],
      [15, 68],
      [23, 51],
      [34, 39],
      [36, 25],
      [41, 14],
    ]),
    eyes: eyes(66, 12),
    stem: [50, 11],
  },
  peach: {
    d:
      smooth([
        [50, 27],
        [60, 19],
        [76, 20],
        [89, 33],
        [93, 53],
        [86, 74],
        [69, 89],
        [50, 95],
        [31, 89],
        [14, 74],
        [7, 53],
        [11, 33],
        [24, 20],
        [40, 19],
      ]) +
      smoothHole([
        [50, 30],
        [46, 36],
        [45, 43],
        [47, 43],
        [48, 37],
        [51, 32],
      ]),
    eyes: eyes(58, 13),
    stem: [50, 24],
  },
  lemon: {
    d: curve((t) => {
      const tip = 9 * Math.abs(Math.cos(t)) ** 14;
      return [50 + (37 + tip) * Math.cos(t), 56 + 31 * Math.sin(t)];
    }, 64),
    eyes: eyes(56, 12),
    stem: [50, 25],
  },
  banana: {
    d: "M17 12Q22 7 30 9C30 30 40 52 58 60C70 65 82 64 92 60Q97 66 92 72C70 92 34 90 18 62C8 44 8 24 17 12Z",
    eyes: eyes(68, 9, 0.75),
    stem: [23, 8],
  },
  pineapple: {
    d:
      circle(50, 64, 31) +
      roundPoly(
        [
          [36, 38],
          [24, 12],
          [41, 25],
          [50, 3],
          [59, 25],
          [76, 12],
          [64, 38],
        ],
        3,
      ) +
      PINEAPPLE_EYES.map(([x, y]) => hole(x, y, 2)).join(""),
    eyes: eyes(62, 11, 0.9),
    stem: [50, 4],
  },
  watermelon: {
    d: `M6 26H94A44 52 0 0 1 6 26Z${SEEDS_WATERMELON.map(([x, y]) => hole(x, y, 2.2)).join("")}`,
    eyes: eyes(43, 13),
    stem: [50, 26],
  },
  avocado: {
    d:
      smooth([
        [50, 7],
        [62, 11],
        [70, 27],
        [78, 49],
        [85, 70],
        [77, 89],
        [61, 97],
        [39, 97],
        [23, 89],
        [15, 70],
        [22, 49],
        [30, 27],
        [38, 11],
      ]) + hole(50, 74, 12),
    eyes: eyes(43, 10, 0.85),
    stem: [50, 7],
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
  ufo: {
    d: `M74 56A24 24 0 0 0 26 56Z${curve((t) => [50 + 45 * Math.cos(t), 68 + 19 * Math.sin(t)])}`,
    eyes: eyes(66, 16, 0.8),
    stem: [50, 32],
  },
};
