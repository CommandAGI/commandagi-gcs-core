/**
 * `@commandagi/gcs-core` — geometric constraint solving, as graphics' `ConstraintBackend`.
 *
 * The browser entry: the backend (`GcsApiImpl` over PlaneGCS) and the one page-wide loader. Node callers
 * (tests, eval Lambdas) import `@commandagi/gcs-core/node` instead. See README.md.
 */
export type { GcsApi, SolveResult, GroupHandle, EntityHandle, ConstraintHandle } from "./api.js";
export { GcsApiImpl } from "./impl.js";
export { loadPlaneGcs, loadedPlaneGcs, resetPlaneGcs, type PlaneGcsHosting } from "./load.js";
