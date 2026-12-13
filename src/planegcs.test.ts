/**
 * PLANEGCS, THROUGH GRAPHICS' MAPPING — what "fully defined" means, against the real solver.
 *
 * Moved from app-3d-design (`src/ui/model/sketch/sketchDiagnostics.test.ts`) with the backend it tests,
 * on 2026-09-11. Graphics' `solve.test.ts` checks what the mapping SENDS through a recording backend;
 * whether PlaneGCS then does what the constraint says is only answerable by loading the WASM, which this
 * does. Three things are held here:
 *
 *   1. EVERY constraint kind the palette can apply, with EVERY segment type (and, for tangent/equal,
 *      every PAIR) graphics' operand typing admits, solves without throwing and without conflict. This is
 *      the check whose absence let the palette offer `radius` and `pointOnCircle` on an arc while
 *      PlaneGCS threw on both (docs/records/findings/2026-09-11-the-sketch-palette-offers-arc-radius-and-point-
 *      on-arc-and-planegcs-throws.md) — and, driven for the first time, it found that arc ENDPOINTS were
 *      never tied to the arc (`arc_rules` was never sent), and that four tangent pairs, six equal pairs
 *      and ellipse-ellipse equality (a WASM fault) were offered and broken.
 *   2. The diagnosis names WHICH constraints conflict and which are redundant, by sketch id.
 *   3. Per-entity freedom: a square dimensioned off a fixed corner is fully defined everywhere; drop one
 *      dimension and exactly the entities that dimension held become free — by one degree, which is
 *      what the geometry says (a rectangle with an unstated width slides in x).
 *
 * Expected values come from the geometry (a radius dimension of 12 puts the arc's endpoints at 12; a
 * rectangle missing its width has one degree of freedom), never from a first run.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONSTRAINT_KINDS,
  OPERAND_SEGMENT_TYPES,
  segmentPairAccepted,
  type ConstraintOperand,
} from "@commandagi/2d-core/geometry/constraints";
import {
  emptySketch,
  measureConstraint,
  segmentPointIds,
  sketchFreedom,
  solveSketch,
  type Sketch,
  type SketchSegment,
} from "@commandagi/2d-core/sketch";
import { createNodePlaneGcs } from "./node.js";

const realSolver = createNodePlaneGcs;

function pt(s: Sketch, id: string, x: number, y: number, fixed = false): void {
  s.points[id] = { id, x, y, ...(fixed ? { fixed } : {}) };
  s.pointOrder.push(id);
}
function seg(s: Sketch, g: SketchSegment): void {
  s.segments[g.id] = g;
  s.segmentOrder.push(g.id);
}

type CurveType = "line" | "circle" | "arc" | "ellipse" | "ellipseArc";

/** Two well-separated instances of every constrainable segment type (`<type>` and `<type>2`), plus
 *  free points p1..p3 for point operands. */
function everything(): Sketch {
  const s = emptySketch();
  const add = (suffix: string, dx: number) => {
    pt(s, `la${suffix}`, dx, -20);
    pt(s, `lb${suffix}`, dx + 30, -18);
    seg(s, { id: `line${suffix}`, type: "line", a: `la${suffix}`, b: `lb${suffix}` });
    pt(s, `cc${suffix}`, dx + 60, 0);
    seg(s, { id: `circle${suffix}`, type: "circle", center: `cc${suffix}`, radius: 5 });
    pt(s, `ac${suffix}`, dx, 80);
    pt(s, `as${suffix}`, dx + 10, 80);
    pt(s, `ae${suffix}`, dx, 90);
    seg(s, { id: `arc${suffix}`, type: "arc", center: `ac${suffix}`, start: `as${suffix}`, end: `ae${suffix}`, radius: 10 });
    pt(s, `ec${suffix}`, dx - 60, 0);
    pt(s, `ef${suffix}`, dx - 56, 0);
    seg(s, { id: `ellipse${suffix}`, type: "ellipse", center: `ec${suffix}`, focus: `ef${suffix}`, minorRadius: 3 });
    pt(s, `qc${suffix}`, dx - 60, 60);
    pt(s, `qf${suffix}`, dx - 56, 60);
    pt(s, `qs${suffix}`, dx - 55, 60);
    pt(s, `qe${suffix}`, dx - 60, 63);
    seg(s, {
      id: `ellipseArc${suffix}`,
      type: "ellipseArc",
      center: `qc${suffix}`,
      focus: `qf${suffix}`,
      minorRadius: 3,
      start: `qs${suffix}`,
      end: `qe${suffix}`,
    });
  };
  add("", 0);
  add("2", 200);
  pt(s, "p1", 3, 3);
  pt(s, "p2", 13, 7);
  pt(s, "p3", -4, 9);
  return s;
}

/** Move every point of segment `b` so its centre sits 1 mm off segment `a`'s centre. */
function nearby(s: Sketch, a: string, b: string): void {
  const sa = s.segments[a] as { center: string };
  const sb = s.segments[b] as SketchSegment & { center: string };
  const ca = s.points[sa.center]!;
  const cb = s.points[sb.center]!;
  const dx = ca.x + 1 - cb.x;
  const dy = ca.y + 1 - cb.y;
  for (const id of segmentPointIds(sb)) {
    s.points[id]!.x += dx;
    s.points[id]!.y += dy;
  }
}

test("every palette kind, over every segment type and pair graphics admits, solves on the real PlaneGCS", async () => {
  const gcs = await realSolver();
  let cases = 0;
  // A conic's rho sends the solver nothing (its weight is written), and a chamfer's distance needs the lines of a chamfer:
  // their own tests are below.
  for (const def of CONSTRAINT_KINDS.filter((d) => d.kind !== "conicRho" && d.kind !== "chamferDistance")) {
    const segOps = def.operands.filter((o): o is Exclude<ConstraintOperand, "point"> => o !== "point");
    const types = segOps.length ? (OPERAND_SEGMENT_TYPES[segOps[0]!] as readonly CurveType[]) : [];
    const combos: CurveType[][] =
      segOps.length === 0
        ? [[]]
        : segOps.length === 1
          ? types.map((t) => [t])
          : types.flatMap((a) => types.map((b) => [a, b])).filter(([a, b]) => segmentPairAccepted(def, a!, b!));
    for (const combo of combos) {
      const s = everything();
      const points = ["p1", "p2", "p3"];
      let pi = 0;
      let si = 0;
      const entities = def.operands.map((o) => {
        if (o === "point") return points[pi++]!;
        const t = combo[si]!;
        // The second segment of a same-type pair is the other instance.
        const id = si > 0 && combo[0] === t ? `${t}2` : t;
        si++;
        return id;
      });
      // Concentric moves one centre onto the other. Across the fixture's 200 mm PlaneGCS does not converge for two
      // arcs (a plain coincident of their centres fails there too), so the second curve starts 1 mm off the first, as
      // a person draws a concentric circle.
      if (def.kind === "concentric") nearby(s, entities[0]!, entities[1]!);
      s.constraints.c = { id: "c", kind: def.kind, entities, ...(def.value ? { value: def.value === "angle" ? 0.5 : 12 } : {}) };
      s.constraintOrder.push("c");
      const label = `${def.kind}(${entities.join(", ")})`;
      let r: ReturnType<typeof solveSketch>;
      try {
        r = solveSketch(s, gcs);
      } catch (err) {
        throw new Error(`${label} threw: ${err instanceof Error ? err.message : String(err)}`);
      }
      assert.deepEqual(r.unresolved, [], label);
      assert.notEqual(r.status, "inconsistent", label);
      assert.deepEqual(r.conflicting, [], label);
      cases++;
    }
  }
  // Pinned from the declarations, so a case that silently stops being generated fails here:
  //   point-only kinds 4 + line kinds (horizontal, vertical, pointOnLine, midpoint, symmetric) 5
  //   + circleLike (pointOnCircle, radius) x {circle, arc} 4 + line pairs (parallel, perpendicular,
  //   angle) 3 + tangent's 7 unordered pairs as 12 ordered + equal's 4 as 5 ordered = 33,
  //   + diameter x {circle, arc} 2 + concentric's 4 ordered circleLike pairs + collinear 1 = 40,
  //   + pointLineDistance 1 + arcLength 1 = 42, + ordinateX 1 + ordinateY 1 + axisAngle 1 = 45.
  assert.equal(cases, 45, `drove ${cases} cases`);
});

test("ordinates from a datum, a line's angle to the x axis and a chamfer's two distances solve to their values", async () => {
  const gcs = await realSolver();
  const s = emptySketch();
  // Ordinates: a point 15 along x and -4 along y from the datum.
  pt(s, "o", 0, 0, true);
  pt(s, "q", 7, 3);
  s.constraints.ox = { id: "ox", kind: "ordinateX", entities: ["q", "o"], value: 15 };
  s.constraints.oy = { id: "oy", kind: "ordinateY", entities: ["q", "o"], value: -4 };
  // A line from a fixed point at 30° to the x axis, 10 long.
  pt(s, "a", 0, 50, true);
  pt(s, "b", 10, 52);
  seg(s, { id: "slant", type: "line", a: "a", b: "b" });
  s.constraints.ang = { id: "ang", kind: "axisAngle", entities: ["slant"], value: Math.PI / 6 };
  s.constraints.len = { id: "len", kind: "distance", entities: ["a", "b"], value: 10 };
  // A corner of a plate at (20, 100), its top edge level and its side upright, chamfered 5 along the top, 3 down the side.
  pt(s, "t0", 0, 100, true);
  pt(s, "t1", 18, 100);
  pt(s, "s1", 20, 98);
  pt(s, "s0", 20, 80, true);
  seg(s, { id: "top", type: "line", a: "t0", b: "t1" });
  seg(s, { id: "cut", type: "line", a: "t1", b: "s1" });
  seg(s, { id: "side", type: "line", a: "s1", b: "s0" });
  s.constraints.h = { id: "h", kind: "horizontal", entities: ["top"] };
  s.constraints.v = { id: "v", kind: "vertical", entities: ["side"] };
  s.constraints.c1 = { id: "c1", kind: "chamferDistance", entities: ["cut", "top"], value: 5 };
  s.constraints.c2 = { id: "c2", kind: "chamferDistance", entities: ["cut", "side"], value: 3 };
  s.constraintOrder.push("ox", "oy", "ang", "len", "h", "v", "c1", "c2");
  const res = solveSketch(s, gcs);
  assert.notEqual(res.status, "inconsistent");
  assert.deepEqual(res.unresolved, []);
  assert.deepEqual(res.conflicting, []);
  const near = (id: string, x: number, y: number) =>
    assert.ok(Math.hypot(s.points[id]!.x - x, s.points[id]!.y - y) < 1e-5, `${id} is at ${s.points[id]!.x}, ${s.points[id]!.y}, not ${x}, ${y}`);
  near("q", 15, -4);
  near("b", 10 * Math.cos(Math.PI / 6), 50 + 10 * Math.sin(Math.PI / 6));
  near("t1", 15, 100);
  near("s1", 20, 97);
  assert.equal(res.status, "ok", "every point is held");
});

test("a point-to-line distance and an arc length solve to their values", async () => {
  const gcs = await realSolver();
  const s = emptySketch();
  pt(s, "a", 0, 0, true);
  pt(s, "b", 20, 0, true);
  pt(s, "p", 8, 5);
  seg(s, { id: "base", type: "line", a: "a", b: "b" });
  pt(s, "c", 0, 30, true);
  pt(s, "s", 10, 30, true);
  pt(s, "e", 0, 40);
  seg(s, { id: "arc", type: "arc", center: "c", start: "s", end: "e", radius: 10 });
  s.constraints.d = { id: "d", kind: "pointLineDistance", entities: ["p", "base"], value: 12 };
  s.constraints.l = { id: "l", kind: "arcLength", entities: ["arc"], value: 10 * Math.PI };
  s.constraintOrder.push("d", "l");
  const res = solveSketch(s, gcs);
  assert.notEqual(res.status, "inconsistent");
  assert.deepEqual(res.conflicting, []);
  assert.ok(Math.abs(Math.abs(s.points.p!.y) - 12) < 1e-6, `p is ${s.points.p!.y} off the line`);
  // Half a turn of a 10 mm circle from (10, 30): the end comes round to (-10, 30).
  assert.ok(Math.hypot(s.points.e!.x + 10, s.points.e!.y - 30) < 1e-5, `the arc ends at ${s.points.e!.x}, ${s.points.e!.y}`);
});

test("a radius dimension and a point-on-circle work on an ARC, and the arc's endpoints follow its radius", async () => {
  const gcs = await realSolver();
  const s = emptySketch();
  pt(s, "c", 0, 0, true);
  pt(s, "a", 10, 0);
  pt(s, "b", 0, 10);
  pt(s, "q", 3, 3);
  seg(s, { id: "arc", type: "arc", center: "c", start: "a", end: "b", radius: 10 });
  s.constraints.r = { id: "r", kind: "radius", entities: ["arc"], value: 12 };
  s.constraints.on = { id: "on", kind: "pointOnCircle", entities: ["q", "arc"] };
  s.constraintOrder.push("r", "on");
  const res = solveSketch(s, gcs);
  assert.notEqual(res.status, "inconsistent");
  const at = (id: string) => Math.hypot(s.points[id]!.x, s.points[id]!.y);
  assert.ok(Math.abs(at("a") - 12) < 1e-6, `start at ${at("a")}`);
  assert.ok(Math.abs(at("b") - 12) < 1e-6, `end at ${at("b")}`);
  assert.ok(Math.abs(at("q") - 12) < 1e-6, `point-on-arc at ${at("q")}`);
  assert.ok(Math.abs((s.segments.arc as { radius: number }).radius - 12) < 1e-6);
});

test("the diagnosis names the constraints that conflict, and the one that is redundant", async () => {
  const gcs = await realSolver();
  const s = emptySketch();
  pt(s, "a", 0, 0, true);
  pt(s, "b", 10, 1);
  seg(s, { id: "l", type: "line", a: "a", b: "b" });
  s.constraints.h = { id: "h", kind: "horizontal", entities: ["l"] };
  s.constraints.v = { id: "v", kind: "vertical", entities: ["l"] };
  s.constraints.d = { id: "d", kind: "distance", entities: ["a", "b"], value: 5 };
  s.constraintOrder.push("h", "v", "d");
  const bad = solveSketch(s, gcs);
  assert.equal(bad.status, "inconsistent");
  // Horizontal AND vertical AND a non-zero length cannot all hold; any two can.
  assert.deepEqual([...bad.conflicting].sort(), ["d", "h", "v"]);

  const t = emptySketch();
  pt(t, "a", 0, 0, true);
  pt(t, "b", 10, 1);
  seg(t, { id: "l", type: "line", a: "a", b: "b" });
  t.constraints.h1 = { id: "h1", kind: "horizontal", entities: ["l"] };
  t.constraints.h2 = { id: "h2", kind: "horizontal", entities: ["l"] };
  t.constraintOrder.push("h1", "h2");
  const twice = solveSketch(t, gcs);
  assert.notEqual(twice.status, "inconsistent");
  assert.equal(twice.redundant.length, 1, `redundant: ${twice.redundant}`);
  assert.ok(["h1", "h2"].includes(twice.redundant[0]!));
});

test("a square dimensioned off a fixed corner is fully defined everywhere; without its width, exactly the right side is free", async () => {
  const gcs = await realSolver();
  const square = (withWidth: boolean): Sketch => {
    const s = emptySketch();
    pt(s, "p0", 0, 0, true);
    pt(s, "p1", 10, 0);
    pt(s, "p2", 10, 10);
    pt(s, "p3", 0, 10);
    const ids = ["p0", "p1", "p2", "p3"];
    ids.forEach((a, i) => seg(s, { id: `l${i}`, type: "line", a, b: ids[(i + 1) % 4]! }));
    const c = (id: string, kind: SketchSegment["type"] | string, entities: string[], value?: number) => {
      s.constraints[id] = { id, kind: kind as never, entities, ...(value !== undefined ? { value } : {}) };
      s.constraintOrder.push(id);
    };
    c("h0", "horizontal", ["l0"]);
    c("v1", "vertical", ["l1"]);
    c("h2", "horizontal", ["l2"]);
    c("v3", "vertical", ["l3"]);
    c("height", "distance", ["p0", "p3"], 10);
    if (withWidth) c("width", "distance", ["p0", "p1"], 10);
    return s;
  };

  const full = square(true);
  solveSketch(full, gcs);
  const f = sketchFreedom(full, gcs);
  assert.equal(f.status, "ok");
  assert.equal(f.dof, 0);
  for (const [id, n] of f.free) assert.equal(n, 0, `${id} should be fully defined`);
  assert.equal(f.free.size, 8, "four points and four lines measured");

  const loose = square(false);
  solveSketch(loose, gcs);
  const g = sketchFreedom(loose, gcs);
  assert.equal(g.status, "under");
  assert.equal(g.dof, 1, "a rectangle with no stated width slides in x — one degree");
  assert.equal(g.free.get("p0"), 0, "the fixed corner");
  assert.equal(g.free.get("p3"), 0, "height from the fixed corner, and vertical");
  assert.equal(g.free.get("p1"), 1);
  assert.equal(g.free.get("p2"), 1);
  assert.equal(g.free.get("l3"), 0, "the left side is fully defined");
  assert.equal(g.free.get("l1"), 1, "the right side slides");
  assert.equal(g.free.get("l0"), 1, "a line with one free end is not defined");
  // Freedom does not move the sketch.
  assert.equal(loose.points.p1!.x, 10);
});

test("an angle dimension turns the second line to that angle, in radians", async () => {
  const gcs = await realSolver();
  const s = emptySketch();
  pt(s, "o", 0, 0, true);
  pt(s, "x", 10, 0, true);
  pt(s, "e", 3, 9);
  seg(s, { id: "base", type: "line", a: "o", b: "x" });
  seg(s, { id: "arm", type: "line", a: "o", b: "e" });
  s.constraints.d = { id: "d", kind: "distance", entities: ["o", "e"], value: 10 };
  s.constraints.a = { id: "a", kind: "angle", entities: ["base", "arm"], value: (2 * Math.PI) / 3 };
  s.constraintOrder.push("d", "a");
  const r = solveSketch(s, gcs);
  assert.equal(r.status, "ok");
  const e = s.points.e!;
  assert.ok(Math.abs(Math.atan2(e.y, e.x) - (2 * Math.PI) / 3) < 1e-6, `arm at ${(Math.atan2(e.y, e.x) * 180) / Math.PI}°`);
});

test("a horizontal and a vertical distance hold p1 - p2, the sign the sketch measures and saved sketches mean", async () => {
  const gcs = await realSolver();
  const s = emptySketch();
  pt(s, "a", 0, 0, true);
  pt(s, "b", 4, 3);
  s.constraints.h = { id: "h", kind: "horizontalDistance", entities: ["a", "b"], value: 10 };
  s.constraints.v = { id: "v", kind: "verticalDistance", entities: ["a", "b"], value: -5 };
  s.constraintOrder.push("h", "v");
  const r = solveSketch(s, gcs);
  assert.equal(r.status, "ok");
  assert.ok(Math.abs(s.points.b!.x + 10) < 1e-9 && Math.abs(s.points.b!.y - 5) < 1e-9, JSON.stringify(s.points.b));
  assert.equal(measureConstraint(s, "horizontalDistance", ["a", "b"]), 10);
  assert.equal(measureConstraint(s, "verticalDistance", ["a", "b"]), -5);
});

test("a blend stays tangent to the lines it joins when one of them turns, and a conic keeps its rho", async () => {
  const { insertBlendCurve, insertConic, insertLine, insertPoint } = await import("@commandagi/2d-core/sketch");
  const gcs = await realSolver();
  const s = emptySketch();
  const a0 = insertPoint(s, 0, 0);
  const a1 = insertPoint(s, 10, 0);
  const b0 = insertPoint(s, 30, 20);
  const b1 = insertPoint(s, 30, 10);
  s.points[a0]!.fixed = true;
  s.points[b0]!.fixed = true;
  const la = insertLine(s, a0, a1);
  const lb = insertLine(s, b0, b1);
  const blend = insertBlendCurve(s, { segment: la, point: a1 }, { segment: lb, point: b1 })!;
  // The first line turns up 20°: its end moves, and the blend's first handle must follow its direction.
  s.points[a1]!.x = 10 * Math.cos(0.35);
  s.points[a1]!.y = 10 * Math.sin(0.35);
  s.points[a1]!.fixed = true;
  const r = solveSketch(s, gcs);
  assert.notEqual(r.status, "inconsistent");
  assert.deepEqual(r.conflicting, []);
  const g = s.segments[blend] as { points: string[] };
  const P = (id: string) => s.points[id]!;
  const h = P(g.points[1]!);
  const cross = (P(a1).x - P(a0).x) * (h.y - P(a1).y) - (P(a1).y - P(a0).y) * (h.x - P(a1).x);
  assert.ok(Math.abs(cross) < 1e-6, `the handle leaves along the line (cross ${cross})`);
  const c = insertConic(s, { x: 0, y: 40 }, { x: 20, y: 40 }, { x: 10, y: 50 }, 0.3)!;
  const rho = Object.values(s.constraints).find((k) => k.kind === "conicRho")!;
  rho.value = 0.7;
  solveSketch(s, gcs);
  const w = (s.segments[c] as { nurbs: { weights: number[] } }).nurbs.weights[1]!;
  assert.ok(Math.abs(w / (1 + w) - 0.7) < 1e-12, "the rho typed is the conic's");
});
