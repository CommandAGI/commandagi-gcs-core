/**
 * ONE PROCESS SOLVES ANY NUMBER OF SKETCHES. Every group's system lives in PlaneGCS's WASM heap, which was a fixed 16 MiB
 * (it now grows, to 2 GiB: ../wasm/build.mjs) and never shrinks. Until 2026-11-04 `freeGroup` forgot a solved group without deleting its system, so a build kept every
 * sketch it solved: bunker's unit (boards of rounded slots, thousands of arcs) failed with `Aborted(OOM)` in its last
 * profiles. Here: 300 sketches of 20 rounded slots each (12,000 arcs), solved one after another by one backend, as a
 * rebuild of a large assembly solves them, in the heap one of them needs. And a solver that traps fails the solve: it was read as "inconsistent", so a
 * build kept the sketch as drawn and its checks passed.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { emptySketch, solveSketch, type Sketch } from "@commandagi/2d-core/sketch";
import { createNodePlaneGcs, nodePlaneGcsHeapBytes } from "./node.js";
import { GcsApiImpl } from "./impl.js";

/** A board of `n` slots, each two lines and two half-circle arcs, tangent where they meet, its length dimensioned. */
function slots(n: number): Sketch {
  const s = emptySketch();
  const pt = (id: string, x: number, y: number) => ((s.points[id] = { id, x, y }), s.pointOrder.push(id));
  const con = (id: string, kind: string, entities: string[], value?: number) => {
    s.constraints[id] = { id, kind: kind as never, entities, ...(value !== undefined ? { value } : {}) };
    s.constraintOrder.push(id);
  };
  for (let i = 0; i < n; i++) {
    const y = i * 10, k = (p: string) => `${p}${i}`;
    pt(k("a"), 0, y - 2); pt(k("b"), 20, y - 2); pt(k("c"), 20, y + 2); pt(k("d"), 0, y + 2);
    pt(k("r"), 20, y); pt(k("l"), 0, y);
    for (const [id, a, b] of [[k("bottom"), k("a"), k("b")], [k("top"), k("c"), k("d")]] as const) {
      s.segments[id] = { id, type: "line", a, b };
      s.segmentOrder.push(id);
    }
    s.segments[k("right")] = { id: k("right"), type: "arc", center: k("r"), start: k("b"), end: k("c"), radius: 2 };
    s.segments[k("left")] = { id: k("left"), type: "arc", center: k("l"), start: k("d"), end: k("a"), radius: 2 };
    s.segmentOrder.push(k("right"), k("left"));
    con(k("h"), "horizontal", [k("bottom")]);
    con(k("t1"), "tangent", [k("bottom"), k("right")]);
    con(k("t2"), "tangent", [k("top"), k("left")]);
    con(k("len"), "distance", [k("a"), k("b")], 20);
  }
  return s;
}

test("one backend solves 300 sketches of 20 rounded slots, one after another", async () => {
  const gcs = await createNodePlaneGcs();
  const statuses = new Set<string>();
  for (let i = 0; i < 300; i++) statuses.add(solveSketch(slots(20), gcs).status);
  assert.deepEqual([...statuses], ["under"]);
  // A sketch kept after its solve would grow the heap by its system each time.
  assert.ok(nodePlaneGcsHeapBytes() <= 32 * 2 ** 20, `the heap is ${nodePlaneGcsHeapBytes() / 2 ** 20} MiB`);
});

test("a solver that traps fails the solve: it is not an inconsistent sketch", async () => {
  const live = await createNodePlaneGcs();
  // PlaneGCS's own wrapper, whose solve traps as the module does when its heap is full.
  const trapping = new GcsApiImpl(() => {
    const w = (live as unknown as { gcsFactory: () => { solve(): number } }).gcsFactory();
    w.solve = () => {
      throw new WebAssembly.RuntimeError("Aborted(OOM)");
    };
    return w as never;
  });
  assert.throws(() => solveSketch(slots(1), trapping), /Aborted\(OOM\)/);
});
