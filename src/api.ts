/**
 * Geometric Constraint Solver (GCS) API — PlaneGCS's side of graphics' `ConstraintBackend` port.
 *
 * The entity→constraint MAPPING is not here: it is `solveSketch` in `@commandagi/2d-core/sketch`, the
 * one place a sketch becomes solver primitives (decided 2026-09-11,
 * docs/records/decisions/2026-09-11-a-sketch-is-a-graphics-document-and-only-the-solver-numerics-are-a-port.md).
 * `ConstraintBackend` declares the primitives that mapping needs; `GcsApi` is that interface plus the
 * few extra primitives PlaneGCS offers, and `GcsApiImpl` (`./impl.ts`) implements it over the WASM.
 * PlaneGCS itself never enters `packages/domain/2d-core` — `check-graphics-boundary` names it a violation.
 *
 * ## Why PlaneGCS?
 *
 * We evaluated SolveSpace (libslvs) but chose PlaneGCS because:
 * - Purpose-built for 2D sketch constraints (exactly what we need)
 * - Active npm package with WASM support
 * - SolveSpace's WASM port is experimental/broken (see github.com/solvespace/solvespace/issues/1037)
 *
 * ## Future: Assembly Constraints
 *
 * For 3D assembly constraints (mates), we'll need a separate solver since PlaneGCS is 2D-only.
 * Options: build libslvs to WASM, custom solver, or physics-based approach.
 */

import type {
  BackendConstraint,
  BackendEntity,
  BackendGroup,
  BackendSolveResult,
  ConstraintBackend,
} from "@commandagi/2d-core/sketch";

export type GroupHandle = BackendGroup;
export type EntityHandle = BackendEntity;
export type ConstraintHandle = BackendConstraint;

export interface SolveResult extends BackendSolveResult {
  ok: boolean;
}

export interface GcsApi extends ConstraintBackend {
  /** Point is on arc (on its circle; PlaneGCS has no angular-range term). */
  addPointOnArc(groupId: GroupHandle, pt: EntityHandle, arc: EntityHandle): ConstraintHandle;

  /** Two points are symmetric about a midpoint (collinear and equidistant) */
  addSymmetricPPP(
    groupId: GroupHandle,
    p1: EntityHandle,
    p2: EntityHandle,
    midpoint: EntityHandle,
  ): ConstraintHandle;

  /** Read solved arc parameters (center, radius, start/end angles) */
  getArc2d(entity: EntityHandle): {
    cx: number;
    cy: number;
    radius: number;
    startAngle: number;
    endAngle: number;
  };

  /** Solve all constraints in a group */
  solve(groupId: GroupHandle): SolveResult;
}
