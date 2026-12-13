/**
 * The browser loader, driven through a FAKE emscripten module served from a `file:` URL — the same
 * `import(url)` the browser performs, minus the network. What is held is the loader's contract, which
 * is exactly where the defect it replaced lived: a singleton that one caller filled and another caller
 * read was two singletons, and the reader always saw `null`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { GcsApiImpl } from "./impl.js";
import { loadPlaneGcs, loadedPlaneGcs, resetPlaneGcs } from "./load.js";

const dir = mkdtempSync(join(tmpdir(), "gcs-core-load-"));

function fakeModule(name: string, body: string): string {
  const file = join(dir, name);
  writeFileSync(file, body);
  return pathToFileURL(file).href;
}

// Records the wasm URL the loader hands `locateFile`, so the test can see hosting reach the glue.
const GOOD = fakeModule(
  "good.mjs",
  `export const seen = [];
   export async function init_planegcs_module(opts) {
     seen.push(opts.locateFile("planegcs.wasm"), opts.locateFile("other.js"));
     return { GcsSystem: class {} };
   }
   export class GcsWrapper { constructor(sys) { this.sys = sys; } }`,
);
const BROKEN = fakeModule(
  "broken.mjs",
  `export async function init_planegcs_module() { throw new Error("wasm fetch failed"); }
   export class GcsWrapper {}`,
);

test("one load, one instance: loadedPlaneGcs() reads what loadPlaneGcs() made", async () => {
  resetPlaneGcs();
  assert.equal(loadedPlaneGcs(), null, "nothing before a load");
  const hosting = { indexUrl: GOOD, wasmUrl: "https://example.test/planegcs.wasm" };
  const a = loadPlaneGcs(hosting);
  const b = loadPlaneGcs(hosting);
  assert.equal(a, b, "a second call shares the first call's promise");
  const gcs = await a;
  assert.ok(gcs instanceof GcsApiImpl);
  assert.equal(loadedPlaneGcs(), gcs, "the synchronous read sees the same instance");
  const mod = (await import(GOOD)) as { seen: string[] };
  assert.deepEqual(mod.seen, ["https://example.test/planegcs.wasm", "other.js"], "only the .wasm is relocated");
});

test("a second, different build on the same page is refused by name", async () => {
  resetPlaneGcs();
  await loadPlaneGcs({ indexUrl: GOOD, wasmUrl: "https://a.test/x.wasm" });
  assert.throws(
    () => loadPlaneGcs({ indexUrl: GOOD, wasmUrl: "https://b.test/x.wasm" }),
    /already loaded/,
  );
});

test("a failed load is not cached: the next call retries", async () => {
  resetPlaneGcs();
  await assert.rejects(loadPlaneGcs({ indexUrl: BROKEN, wasmUrl: "w" }), /wasm fetch failed/);
  assert.equal(loadedPlaneGcs(), null);
  // Same hosting would be refused if the rejected load were still held; a different one proves the slot is free.
  const gcs = await loadPlaneGcs({ indexUrl: GOOD, wasmUrl: "w2" });
  assert.equal(loadedPlaneGcs(), gcs);
  resetPlaneGcs();
});
