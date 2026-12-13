/**
 * THE BROWSER LOADER — one PlaneGCS instance per page, shared by every editor that solves a sketch.
 *
 * Before 2026-09-11 there were TWO singletons, both in app-3d-design: `ui/kernel/index.ts`
 * `loadSketchSolver` (which the document store called) and `ui/kernel/gcs/index.ts` `loadGcs` (which
 * nothing called). The sketch toolbar read the SECOND one through `getGcs()`, so it was always `null`,
 * and the per-entity "fully defined" readout that S7 built was never computed in the editor. There is
 * one singleton now, here, and {@link loadedPlaneGcs} reads the instance {@link loadPlaneGcs} made.
 *
 * WHERE the WASM is served is a fact about the deployment and stays with it
 * (`@commandagi/appkit-ui/contract` `PLANEGCS_INDEX_URL` / `PLANEGCS_WASM_URL`): the caller passes it.
 * HOW it is loaded is here. The emscripten glue is imported at RUNTIME with `webpackIgnore`, because
 * webpack cannot parse its `new URL("./", import.meta.url)` Node branch and Next overrides every
 * parser knob that would let it skip it — the reason the whole `dist/` tree is mirrored to R2. This file
 * therefore imports `@salusoft89/planegcs` for its TYPES only; Node callers use `./node.ts`.
 */

import type { GcsWrapper } from "@salusoft89/planegcs"; // type-only (erased)
import type { GcsApi } from "./api.js";
import { GcsApiImpl } from "./impl.js";

/** Where a browser build finds PlaneGCS: its ESM entry and its `.wasm`, as absolute URLs. */
export interface PlaneGcsHosting {
  indexUrl: string;
  wasmUrl: string;
}

/** The minimal shape of the emscripten module this loader calls. */
interface PlanegcsModule {
  init_planegcs_module: (opts?: {
    locateFile?: (p: string) => string;
  }) => Promise<{ GcsSystem: new () => unknown }>;
  GcsWrapper: new (sys: unknown) => GcsWrapper;
}

let loading: { hosting: PlaneGcsHosting; promise: Promise<GcsApi> } | null = null;
let loaded: GcsApi | null = null;

/**
 * Load PlaneGCS once and return the shared backend. A second call returns the same promise.
 *
 * A second call naming DIFFERENT hosting throws: two editors on one page asking for two builds of the
 * solver is a configuration error, and quietly handing the second one the first one's build would make
 * the answer depend on which editor happened to open first.
 */
export function loadPlaneGcs(hosting: PlaneGcsHosting): Promise<GcsApi> {
  if (loading) {
    if (loading.hosting.indexUrl !== hosting.indexUrl || loading.hosting.wasmUrl !== hosting.wasmUrl) {
      throw new Error(
        `PlaneGCS is already loaded from ${loading.hosting.indexUrl}; a second build (${hosting.indexUrl}) was requested`,
      );
    }
    return loading.promise;
  }
  const promise = (async () => {
    const planegcs = (await import(/* webpackIgnore: true */ hosting.indexUrl)) as PlanegcsModule;
    const module = await planegcs.init_planegcs_module({
      locateFile: (path: string) => (path.endsWith(".wasm") ? hosting.wasmUrl : path),
    });
    const gcs = new GcsApiImpl(() => new planegcs.GcsWrapper(new module.GcsSystem()));
    loaded = gcs;
    return gcs;
  })();
  // A failed load is not cached: the next caller retries rather than inheriting a rejected promise
  // for the life of the page.
  promise.catch(() => {
    if (loading?.promise === promise) loading = null;
  });
  loading = { hosting, promise };
  return promise;
}

/** The backend {@link loadPlaneGcs} produced, or `null` while it has not finished (or never ran). */
export function loadedPlaneGcs(): GcsApi | null {
  return loaded;
}

/** Forget the loaded instance (tearing down between documents; a test that needs a fresh load). */
export function resetPlaneGcs(): void {
  loading = null;
  loaded = null;
}
