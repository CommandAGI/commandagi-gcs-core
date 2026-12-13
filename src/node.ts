/**
 * THE NODE LOADER — our PlaneGCS build (../wasm: its heap grows, build.mjs says why), for the 3D design service, its
 * cloud images and every test. The wrapper (GcsWrapper) is the npm package's.
 *
 * A separate entry point (`@commandagi/gcs-core/node`) because this one IMPORTS the emscripten module,
 * and a browser bundle must never see that import (`./load.ts` says why). Node reads the `.wasm` beside
 * the glue on disk, so there is no hosting to name (a bundle of this file carries planegcs.wasm beside itself:
 * scripts/workbench/threed-service.mjs).
 *
 * Each call makes a NEW backend over one shared WASM module — the backend keeps per-group state, and two
 * services in one process should not share handles. Initialising the module is ~14 ms and happens once.
 */

import { GcsWrapper } from "@salusoft89/planegcs";
import init_planegcs_module from "../wasm/planegcs.js";
import { GcsApiImpl } from "./impl.js";

let modulePromise: ReturnType<typeof init_planegcs_module> | null = null;
let heap: { HEAP8: Int8Array } | null = null;

/** A PlaneGCS backend in Node. */
export async function createNodePlaneGcs(): Promise<GcsApiImpl> {
  modulePromise ??= init_planegcs_module();
  const module = (await modulePromise) as unknown as { GcsSystem: new () => unknown; HEAP8: Int8Array };
  heap = module;
  return new GcsApiImpl(() => new GcsWrapper(new module.GcsSystem() as never));
}

/** The bytes the shared module's heap holds now: its peak, since a WebAssembly memory grows and never shrinks. */
export function nodePlaneGcsHeapBytes(): number {
  return heap?.HEAP8.buffer.byteLength ?? 0;
}
