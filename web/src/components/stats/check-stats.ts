// Offline check for the pure stats maths: pnpm exec tsx web/src/components/stats/check-stats.ts
import assert from "node:assert/strict";
import { clamp01, easeOutCubic, ringArcs, tweenAt } from "./math.ts";

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b}`);

// easeOutCubic: endpoints, clamping, monotone
near(easeOutCubic(0), 0);
near(easeOutCubic(1), 1);
near(easeOutCubic(-3), 0);
near(easeOutCubic(9), 1);
let prev = -1;
for (let i = 0; i <= 100; i++) {
  const v = easeOutCubic(i / 100);
  assert.ok(v >= prev, "easeOutCubic is monotone");
  prev = v;
}
near(clamp01(Number.NaN), 0);

// tweenAt: endpoints, clamped, monotone, zero duration
near(tweenAt(0, 80, 0, 700), 0);
near(tweenAt(0, 80, 700, 700), 80);
near(tweenAt(0, 80, 5000, 700), 80);
near(tweenAt(0, 80, -50, 700), 0);
near(tweenAt(10, 20, 100, 0), 20);
prev = -Infinity;
for (let ms = 0; ms <= 700; ms += 35) {
  const v = tweenAt(0, 80, ms, 700);
  assert.ok(v >= prev, "tweenAt is monotone");
  prev = v;
}

// ringArcs: a single 0.8 segment is 0.8 of the circumference
const C = 2 * Math.PI * 32;
const single = ringArcs([0.8], 1, C, 2);
near(single[0].dash, 0.8 * C);
near(single[0].offset, 0);

// two segments: dashes plus gaps sum to the circumference; second starts where the first ends
const two = ringArcs([0.8, 0.2], 1, C, 2);
near(two[0].dash + two[1].dash, C - 4);
near(two[0].offset, 0);
near(two[1].offset, -0.8 * C);
for (const a of two) near(a.dash + a.gap, C);

// zero segment draws nothing; zero total does not divide by zero
near(ringArcs([0, 1], 1, C, 2)[0].dash, 0);
near(ringArcs([0.5], 0, C, 0)[0].dash, 0.5 * C);

console.log("PASS check-stats");
