/**
 * GcsApi implementation using PlaneGCS from FreeCAD.
 *
 * PlaneGCS is the constraint solver used by FreeCAD's Sketcher workbench. This class is graphics'
 * `ConstraintBackend` over it: `solveSketch` / `sketchFreedom` in `@commandagi/2d-core/sketch` decide
 * what each constraint MEANS; this decides how PlaneGCS spells it. It moved here from
 * `app-3d-design/src/ui/kernel/gcs/impl.ts` on 2026-09-11 when Draw became its second consumer
 * (docs/records/decisions/2026-09-11-planegcs-leaves-the-3d-applet-as-gcs-core-and-draw-holds-a-sketch-node.md).
 *
 * It takes a FACTORY for PlaneGCS systems rather than loading the WASM itself, so the same class runs
 * over the browser's R2-hosted build (`./load.ts`) and Node's installed one (`./node.ts`).
 */

import type { GcsWrapper } from "@salusoft89/planegcs";
import type { GcsApi, GroupHandle, EntityHandle, ConstraintHandle, SolveResult } from "./api.js";

interface Group {
  id: GroupHandle;
  points: Map<EntityHandle, { x: number; y: number; pointId: string }>;
  lines: Map<EntityHandle, { p1: EntityHandle; p2: EntityHandle; id: string }>;
  circles: Map<EntityHandle, { center: EntityHandle; radius: number; id: string }>;
  arcs: Map<
    EntityHandle,
    { center: EntityHandle; start: EntityHandle; end: EntityHandle; id: string }
  >;
  ellipses: Map<
    EntityHandle,
    {
      center: EntityHandle;
      focus: EntityHandle;
      minorRadius: number;
      start?: EntityHandle;
      end?: EntityHandle;
      id: string;
    }
  >;
  constraints: Set<ConstraintHandle>;
  gcs: GcsWrapper;
}

let nextGroupId = 1;
let nextGlobalEntityId = 1;
let nextGlobalConstraintId = 1;

export class GcsApiImpl implements GcsApi {
  private groups: Map<GroupHandle, Group> = new Map();
  private gcsFactory: () => GcsWrapper;

  constructor(gcsFactory: () => GcsWrapper) {
    this.gcsFactory = gcsFactory;
  }

  createGroup(): GroupHandle {
    const id = nextGroupId++;
    const gcs = this.gcsFactory();
    this.groups.set(id, {
      id,
      points: new Map(),
      lines: new Map(),
      circles: new Map(),
      arcs: new Map(),
      ellipses: new Map(),
      constraints: new Set(),
      gcs,
    });
    return id;
  }

  /**
   * A group's system lives in PlaneGCS's WASM heap, which never shrinks: it is deleted with the group, or a build that
   * solves many sketches runs out of memory (src/heap.test.ts).
   */
  freeGroup(groupId: GroupHandle): void {
    const group = this.groups.get(groupId);
    if (!group) return;
    this.groups.delete(groupId);
    group.gcs.destroy_gcs_module();
  }

  private getGroup(groupId: GroupHandle): Group {
    const group = this.groups.get(groupId);
    if (!group) throw new Error(`Group ${groupId} not found`);
    return group;
  }

  addPoint2d(groupId: GroupHandle, x: number, y: number, fixed = false): EntityHandle {
    const group = this.getGroup(groupId);
    const entityId = nextGlobalEntityId++;
    const pointId = `pt_${entityId}`;

    group.gcs.push_primitives_and_params([
      {
        type: "point" as const,
        id: pointId,
        x,
        y,
        fixed,
      },
    ]);

    group.points.set(entityId, { x, y, pointId });
    return entityId;
  }

  getPoint2d(pointId: EntityHandle): { x: number; y: number } {
    for (const group of Array.from(this.groups.values())) {
      const point = group.points.get(pointId);
      if (point) {
        const primitives = group.gcs.sketch_index.get_primitives();
        const ptData = primitives.find((p: any) => p.id === point.pointId);
        if (ptData && ptData.type === "point") {
          return { x: ptData.x as number, y: ptData.y as number };
        }
        return { x: point.x, y: point.y };
      }
    }
    throw new Error(`Point ${pointId} not found`);
  }

  getRadius(entity: EntityHandle): number {
    for (const group of Array.from(this.groups.values())) {
      const circle = group.circles.get(entity);
      const arc = group.arcs.get(entity);
      const rec = circle ?? arc;
      if (rec) {
        const primitives = group.gcs.sketch_index.get_primitives();
        const data = primitives.find((p: any) => p.id === rec.id) as any;
        if (data && typeof data.radius === "number") return data.radius as number;
        return circle ? circle.radius : 0;
      }
    }
    throw new Error(`Circle/arc ${entity} not found`);
  }

  getArc2d(entity: EntityHandle): {
    cx: number;
    cy: number;
    radius: number;
    startAngle: number;
    endAngle: number;
  } {
    for (const group of Array.from(this.groups.values())) {
      const arc = group.arcs.get(entity);
      if (arc) {
        const primitives = group.gcs.sketch_index.get_primitives();
        const data = primitives.find((p: any) => p.id === arc.id) as any;
        const center = this.getPoint2d(arc.center);
        if (data && data.type === "arc") {
          return {
            cx: center.x,
            cy: center.y,
            radius: data.radius as number,
            startAngle: data.start_angle as number,
            endAngle: data.end_angle as number,
          };
        }
      }
    }
    throw new Error(`Arc ${entity} not found`);
  }

  addLine2d(groupId: GroupHandle, p1: EntityHandle, p2: EntityHandle): EntityHandle {
    const group = this.getGroup(groupId);
    const entityId = nextGlobalEntityId++;
    const id = `line_${entityId}`;

    const pt1 = group.points.get(p1);
    const pt2 = group.points.get(p2);
    if (!pt1 || !pt2) throw new Error("Points not found for line");

    group.gcs.push_primitives_and_params([
      {
        type: "line" as const,
        id,
        p1_id: pt1.pointId,
        p2_id: pt2.pointId,
      },
    ]);

    group.lines.set(entityId, { p1, p2, id });
    return entityId;
  }

  addCircle2d(groupId: GroupHandle, center: EntityHandle, radius: number): EntityHandle {
    const group = this.getGroup(groupId);
    const entityId = nextGlobalEntityId++;
    const id = `circle_${entityId}`;

    const centerPt = group.points.get(center);
    if (!centerPt) throw new Error("Center point not found");

    group.gcs.push_primitives_and_params([
      {
        type: "circle" as const,
        id,
        c_id: centerPt.pointId,
        radius,
      },
    ]);

    group.circles.set(entityId, { center, radius, id });
    return entityId;
  }

  addArc2d(
    groupId: GroupHandle,
    center: EntityHandle,
    start: EntityHandle,
    end: EntityHandle,
  ): EntityHandle {
    const group = this.getGroup(groupId);
    const entityId = nextGlobalEntityId++;
    const id = `arc_${entityId}`;

    const centerPt = group.points.get(center);
    const startPt = group.points.get(start);
    const endPt = group.points.get(end);
    if (!centerPt || !startPt || !endPt) throw new Error("Points not found for arc");

    const dx = startPt.x - centerPt.x;
    const dy = startPt.y - centerPt.y;
    const radius = Math.sqrt(dx * dx + dy * dy);

    const startAngle = Math.atan2(startPt.y - centerPt.y, startPt.x - centerPt.x);
    const endAngle = Math.atan2(endPt.y - centerPt.y, endPt.x - centerPt.x);

    group.gcs.push_primitives_and_params([
      {
        type: "arc" as const,
        id,
        c_id: centerPt.pointId,
        start_id: startPt.pointId,
        end_id: endPt.pointId,
        radius,
        start_angle: startAngle,
        end_angle: endAngle,
      },
      // THE ARC'S ENDPOINTS ARE ON THE ARC. PlaneGCS stores an arc as centre + radius + two angles
      // PLUS separate start/end points, and ties them together only through this `arc_rules`
      // constraint — the wrapper does not add it. Without it the endpoints were free points beside an
      // arc they were not on: a radius dimension moved a radius nobody draws (the geometry is drawn from
      // |start - centre|), and a tangency landed on the parametric arc while the drawn one stayed put.
      { type: "arc_rules" as const, id: `rules_${id}`, a_id: id },
    ]);

    group.arcs.set(entityId, { center, start, end, id });
    return entityId;
  }

  addEllipse2d(
    groupId: GroupHandle,
    center: EntityHandle,
    focus: EntityHandle,
    minorRadius: number,
  ): EntityHandle {
    const group = this.getGroup(groupId);
    const entityId = nextGlobalEntityId++;
    const id = `ellipse_${entityId}`;

    const centerPt = group.points.get(center);
    const focusPt = group.points.get(focus);
    if (!centerPt || !focusPt) throw new Error("Points not found for ellipse");

    group.gcs.push_primitives_and_params([
      {
        type: "ellipse" as const,
        id,
        c_id: centerPt.pointId,
        focus1_id: focusPt.pointId,
        radmin: minorRadius,
      },
    ]);

    group.ellipses.set(entityId, { center, focus, minorRadius, id });
    return entityId;
  }

  addArcOfEllipse2d(
    groupId: GroupHandle,
    center: EntityHandle,
    focus: EntityHandle,
    minorRadius: number,
    start: EntityHandle,
    end: EntityHandle,
  ): EntityHandle {
    const group = this.getGroup(groupId);
    const entityId = nextGlobalEntityId++;
    const id = `arc_of_ellipse_${entityId}`;

    const centerPt = group.points.get(center);
    const focusPt = group.points.get(focus);
    const startPt = group.points.get(start);
    const endPt = group.points.get(end);
    if (!centerPt || !focusPt || !startPt || !endPt) {
      throw new Error("Points not found for elliptical arc");
    }

    // The seed angles are the ELLIPSE PARAMETER of each endpoint, not its polar angle. On an ellipse
    // the two agree only on the axes, so seeding with the polar angle starts the solver on an arc that
    // spans the wrong sweep and it converges to a different arc than the one drawn.
    const dxf = focusPt.x - centerPt.x;
    const dyf = focusPt.y - centerPt.y;
    const c = Math.hypot(dxf, dyf);
    const b = Math.abs(minorRadius);
    const a = Math.sqrt(c * c + b * b);
    const ux = c > 1e-12 ? dxf / c : 1;
    const uy = c > 1e-12 ? dyf / c : 0;
    const param = (px: number, py: number): number => {
      const dx = px - centerPt.x;
      const dy = py - centerPt.y;
      return Math.atan2((-uy * dx + ux * dy) / (b || 1), (ux * dx + uy * dy) / (a || 1));
    };

    group.gcs.push_primitives_and_params([
      {
        type: "arc_of_ellipse" as const,
        id,
        c_id: centerPt.pointId,
        focus1_id: focusPt.pointId,
        radmin: minorRadius,
        start_id: startPt.pointId,
        end_id: endPt.pointId,
        start_angle: param(startPt.x, startPt.y),
        end_angle: param(endPt.x, endPt.y),
      },
      // The elliptical arc's endpoints are on it — see `arc_rules` in addArc2d; the same gap.
      { type: "arc_of_ellipse_rules" as const, id: `rules_${id}`, a_id: id },
    ]);

    group.ellipses.set(entityId, { center, focus, minorRadius, start, end, id });
    return entityId;
  }

  getMinorRadius(entity: EntityHandle): number {
    for (const group of Array.from(this.groups.values())) {
      const rec = group.ellipses.get(entity);
      if (rec) {
        const primitives = group.gcs.sketch_index.get_primitives();
        const data = primitives.find((p: any) => p.id === rec.id) as any;
        if (data && typeof data.radmin === "number") return data.radmin as number;
        return rec.minorRadius;
      }
    }
    throw new Error(`Ellipse ${entity} not found`);
  }

  addCoincident(groupId: GroupHandle, p1: EntityHandle, p2: EntityHandle): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;

    const pt1 = group.points.get(p1);
    const pt2 = group.points.get(p2);
    if (!pt1 || !pt2) throw new Error("Points not found");

    group.gcs.push_primitives_and_params([
      {
        type: "p2p_coincident" as const,
        id: `c_${constraintId}`,
        p1_id: pt1.pointId,
        p2_id: pt2.pointId,
      },
    ]);

    group.constraints.add(constraintId);
    return constraintId;
  }

  addHorizontal(groupId: GroupHandle, line: EntityHandle): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;
    const lineData = group.lines.get(line);
    if (!lineData) throw new Error(`Line ${line} not found`);

    group.gcs.push_primitives_and_params([
      {
        type: "horizontal_l" as const,
        id: `c_${constraintId}`,
        l_id: lineData.id,
      },
    ]);

    group.constraints.add(constraintId);
    return constraintId;
  }

  addVertical(groupId: GroupHandle, line: EntityHandle): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;
    const lineData = group.lines.get(line);
    if (!lineData) throw new Error(`Line ${line} not found`);

    group.gcs.push_primitives_and_params([
      {
        type: "vertical_l" as const,
        id: `c_${constraintId}`,
        l_id: lineData.id,
      },
    ]);

    group.constraints.add(constraintId);
    return constraintId;
  }

  addParallel(groupId: GroupHandle, l1: EntityHandle, l2: EntityHandle): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;
    const line1 = group.lines.get(l1);
    const line2 = group.lines.get(l2);
    if (!line1 || !line2) throw new Error("Lines not found");

    group.gcs.push_primitives_and_params([
      {
        type: "parallel" as const,
        id: `c_${constraintId}`,
        l1_id: line1.id,
        l2_id: line2.id,
      },
    ]);

    group.constraints.add(constraintId);
    return constraintId;
  }

  addPerpendicular(groupId: GroupHandle, l1: EntityHandle, l2: EntityHandle): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;
    const line1 = group.lines.get(l1);
    const line2 = group.lines.get(l2);
    if (!line1 || !line2) throw new Error("Lines not found");

    group.gcs.push_primitives_and_params([
      {
        type: "perpendicular_ll" as const,
        id: `c_${constraintId}`,
        l1_id: line1.id,
        l2_id: line2.id,
      },
    ]);

    group.constraints.add(constraintId);
    return constraintId;
  }

  /**
   * Which KIND of entity a handle names, and PlaneGCS's id for it.
   *
   * Constraints like tangency and equality are defined per PAIR of kinds — `tangent_lc`, `tangent_la`,
   * `tangent_ca`, `tangent_aa`, `tangent_le` — so dispatching them needs the kind, not just the id.
   */
  private classify(
    group: Group,
    e: EntityHandle,
  ): { kind: "line" | "circle" | "arc" | "ellipse"; id: string } | null {
    const line = group.lines.get(e);
    if (line) return { kind: "line", id: line.id };
    const circle = group.circles.get(e);
    if (circle) return { kind: "circle", id: circle.id };
    const arc = group.arcs.get(e);
    if (arc) return { kind: "arc", id: arc.id };
    const ellipse = group.ellipses.get(e);
    if (ellipse) return { kind: "ellipse", id: ellipse.id };
    return null;
  }

  /**
   * Tangency between any two of line / circle / arc / ellipse.
   *
   * PREVIOUSLY THIS SILENTLY DID NOTHING for most pairs. It looked only in `group.circles` and
   * `group.lines` — and an ARC is not in `group.circles`, it is in `group.arcs` — so tangent between a
   * line and an arc, or between two arcs, registered a constraint id, added it to the group's set, and
   * pushed no primitive. The sketch then reported one more constraint than it had, the DOF count was
   * wrong, and the geometry did not move. Line-to-arc tangency is the single most common tangency in
   * mechanical sketching.
   *
   * An unsupported pair now THROWS. A constraint that cannot be expressed is not a constraint that
   * quietly holds; the caller has to know.
   */
  addTangent(groupId: GroupHandle, e1: EntityHandle, e2: EntityHandle): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;
    const a = this.classify(group, e1);
    const b = this.classify(group, e2);
    if (!a || !b) throw new Error("Tangent: entity not found");
    const id = `c_${constraintId}`;
    // Normalize the order so each pair is written once: line < circle < arc < ellipse.
    const rank = { line: 0, circle: 1, arc: 2, ellipse: 3 } as const;
    const [x, y] = rank[a.kind] <= rank[b.kind] ? [a, b] : [b, a];
    const pair = `${x.kind}-${y.kind}`;
    switch (pair) {
      case "line-circle":
        group.gcs.push_primitives_and_params([
          { type: "tangent_lc" as const, id, l_id: x.id, c_id: y.id },
        ]);
        break;
      case "line-arc":
        group.gcs.push_primitives_and_params([
          { type: "tangent_la" as const, id, l_id: x.id, a_id: y.id },
        ]);
        break;
      case "line-ellipse":
        group.gcs.push_primitives_and_params([
          { type: "tangent_le" as const, id, l_id: x.id, e_id: y.id },
        ]);
        break;
      case "circle-circle":
        group.gcs.push_primitives_and_params([
          { type: "tangent_cc" as const, id, c1_id: x.id, c2_id: y.id },
        ]);
        break;
      case "circle-arc":
        group.gcs.push_primitives_and_params([
          { type: "tangent_ca" as const, id, c_id: x.id, a_id: y.id },
        ]);
        break;
      case "arc-arc":
        group.gcs.push_primitives_and_params([
          { type: "tangent_aa" as const, id, a1_id: x.id, a2_id: y.id },
        ]);
        break;
      default:
        throw new Error(`Tangent is not defined between ${a.kind} and ${b.kind}`);
    }
    group.constraints.add(constraintId);
    return constraintId;
  }

  /**
   * Equal length (two lines) or equal radius (two curves).
   *
   * Like {@link addTangent}, this used to look only at lines and circles, so "equal" between two ARCS
   * — the second most common use of the constraint after two lines — added nothing while reporting
   * that it had. Unsupported pairs throw.
   */
  addEqual(groupId: GroupHandle, e1: EntityHandle, e2: EntityHandle): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;
    const a = this.classify(group, e1);
    const b = this.classify(group, e2);
    if (!a || !b) throw new Error("Equal: entity not found");
    const id = `c_${constraintId}`;
    const rank = { line: 0, circle: 1, arc: 2, ellipse: 3 } as const;
    const [x, y] = rank[a.kind] <= rank[b.kind] ? [a, b] : [b, a];
    const pair = `${x.kind}-${y.kind}`;
    switch (pair) {
      case "line-line":
        group.gcs.push_primitives_and_params([
          { type: "equal_length" as const, id, l1_id: x.id, l2_id: y.id },
        ]);
        break;
      case "circle-circle":
        group.gcs.push_primitives_and_params([
          { type: "equal_radius_cc" as const, id, c1_id: x.id, c2_id: y.id },
        ]);
        break;
      case "circle-arc":
        group.gcs.push_primitives_and_params([
          { type: "equal_radius_ca" as const, id, c1_id: x.id, a2_id: y.id },
        ]);
        break;
      case "arc-arc":
        group.gcs.push_primitives_and_params([
          { type: "equal_radius_aa" as const, id, a1_id: x.id, a2_id: y.id },
        ]);
        break;
      // NO "ellipse-ellipse". PlaneGCS's `equal_radii_ee` faults inside this build's WASM ("null
      // function or function signature mismatch", @salusoft89/planegcs 1.1.7, measured 2026-09-11) and
      // the solve came back inconsistent with nothing to say why. Refusing by name is the honest answer
      // until a build expresses it; graphics' `equal` pair list does not offer it.
      default:
        throw new Error(`Equal is not defined between ${a.kind} and ${b.kind}`);
    }
    group.constraints.add(constraintId);
    return constraintId;
  }

  addPointOnLine(groupId: GroupHandle, pt: EntityHandle, line: EntityHandle): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;
    const lineData = group.lines.get(line);
    const pointData = group.points.get(pt);
    if (!lineData || !pointData) throw new Error("Line or point not found");

    group.gcs.push_primitives_and_params([
      {
        type: "p2l_distance" as const,
        id: `c_${constraintId}`,
        p_id: pointData.pointId,
        l_id: lineData.id,
        distance: 0,
      },
    ]);

    group.constraints.add(constraintId);
    return constraintId;
  }

  addMidpoint(groupId: GroupHandle, pt: EntityHandle, line: EntityHandle): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;
    const lineData = group.lines.get(line);
    const pointData = group.points.get(pt);
    if (!lineData || !pointData) throw new Error("Line or point not found");

    const p1 = group.points.get(lineData.p1);
    const p2 = group.points.get(lineData.p2);
    if (!p1 || !p2) throw new Error("Line endpoints not found");

    group.gcs.push_primitives_and_params([
      {
        type: "p2p_symmetric_ppp" as const,
        id: `c_${constraintId}`,
        p1_id: p1.pointId,
        p2_id: p2.pointId,
        p_id: pointData.pointId,
      },
    ]);

    group.constraints.add(constraintId);
    return constraintId;
  }

  /**
   * A point on a CIRCLE-LIKE segment: a circle or an arc (graphics' `circleLike` operand).
   *
   * This looked only in `group.circles`, and an arc lives in `group.arcs`, so the palette's "point on
   * circle" on an arc — which it offers — threw "Circle or point not found" and failed the whole sketch
   * solve (docs/records/findings/2026-09-11-the-sketch-palette-offers-arc-radius-and-point-on-arc-and-planegcs-
   * throws.md). An arc goes to {@link addPointOnArc}.
   */
  addPointOnCircle(groupId: GroupHandle, pt: EntityHandle, circle: EntityHandle): ConstraintHandle {
    const group = this.getGroup(groupId);
    if (group.arcs.has(circle)) return this.addPointOnArc(groupId, pt, circle);
    const constraintId = nextGlobalConstraintId++;
    const circleData = group.circles.get(circle);
    const pointData = group.points.get(pt);
    if (!circleData || !pointData) throw new Error("Circle or point not found");

    const centerPoint = group.points.get(circleData.center);
    if (!centerPoint) throw new Error("Circle center point not found");

    // A point is on a circle if its distance from the center equals the radius
    // We'll read the circle's radius parameter and use it as the constraint distance
    const radiusParam = { o_id: circleData.id, prop: "radius" as const };

    group.gcs.push_primitives_and_params([
      {
        type: "p2p_distance" as const,
        id: `c_${constraintId}`,
        p1_id: pointData.pointId,
        p2_id: centerPoint.pointId,
        distance: radiusParam,
      },
    ]);

    group.constraints.add(constraintId);
    return constraintId;
  }

  addPointOnArc(groupId: GroupHandle, pt: EntityHandle, arc: EntityHandle): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;
    const arcData = group.arcs.get(arc);
    const pointData = group.points.get(pt);
    if (!arcData || !pointData) throw new Error("Arc or point not found");

    const centerPoint = group.points.get(arcData.center);
    if (!centerPoint) throw new Error("Arc center point not found");

    // PlaneGCS's own point-on-arc: the point is on the arc's CIRCLE (its distance from the centre is the
    // arc's radius parameter). PlaneGCS has no angular-range term, so the point may lie on the circle
    // outside the arc's sweep — the same meaning FreeCAD's sketcher gives it.
    group.gcs.push_primitives_and_params([
      { type: "point_on_arc" as const, id: `c_${constraintId}`, p_id: pointData.pointId, a_id: arcData.id },
    ]);

    group.constraints.add(constraintId);
    return constraintId;
  }

  addSymmetric(
    groupId: GroupHandle,
    p1: EntityHandle,
    p2: EntityHandle,
    line: EntityHandle,
  ): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;

    const pt1 = group.points.get(p1);
    const pt2 = group.points.get(p2);
    const lineData = group.lines.get(line);
    if (!pt1 || !pt2 || !lineData)
      throw new Error("Points or line not found for symmetric constraint");

    group.gcs.push_primitives_and_params([
      {
        type: "p2p_symmetric_ppl" as const,
        id: `c_${constraintId}`,
        p1_id: pt1.pointId,
        p2_id: pt2.pointId,
        l_id: lineData.id,
      },
    ]);

    group.constraints.add(constraintId);
    return constraintId;
  }

  addSymmetricPPP(
    groupId: GroupHandle,
    p1: EntityHandle,
    p2: EntityHandle,
    midpoint: EntityHandle,
  ): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;

    const pt1 = group.points.get(p1);
    const pt2 = group.points.get(p2);
    const midPt = group.points.get(midpoint);
    if (!pt1 || !pt2 || !midPt) throw new Error("Points not found for symmetric PPP constraint");

    group.gcs.push_primitives_and_params([
      {
        type: "p2p_symmetric_ppp" as const,
        id: `c_${constraintId}`,
        p1_id: pt1.pointId,
        p2_id: pt2.pointId,
        p_id: midPt.pointId,
      },
    ]);

    group.constraints.add(constraintId);
    return constraintId;
  }

  addDistance(
    groupId: GroupHandle,
    p1: EntityHandle,
    p2: EntityHandle,
    distance: number,
  ): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;

    const pt1 = group.points.get(p1);
    const pt2 = group.points.get(p2);
    if (!pt1 || !pt2) throw new Error("Points not found");

    group.gcs.push_primitives_and_params([
      {
        type: "p2p_distance" as const,
        id: `c_${constraintId}`,
        p1_id: pt1.pointId,
        p2_id: pt2.pointId,
        distance,
      },
    ]);

    group.constraints.add(constraintId);
    return constraintId;
  }

  addAngle(
    groupId: GroupHandle,
    l1: EntityHandle,
    l2: EntityHandle,
    angleRad: number,
  ): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;
    const line1 = group.lines.get(l1);
    const line2 = group.lines.get(l2);
    if (!line1 || !line2) throw new Error("Lines not found");

    group.gcs.push_primitives_and_params([
      {
        type: "l2l_angle_ll" as const,
        id: `c_${constraintId}`,
        l1_id: line1.id,
        l2_id: line2.id,
        // PlaneGCS reads an angle in RADIANS. Sending degrees (as this did until 2026-11-19) solved a 120° dimension to
        // 120 rad, 35.5°: an angle dimension turned the geometry to a value nobody typed.
        angle: angleRad,
      },
    ]);

    group.constraints.add(constraintId);
    return constraintId;
  }

  /**
   * The radius of a circle OR AN ARC. Like {@link addPointOnCircle} this looked only in `group.circles`,
   * so a radius dimension on an arc threw "Circle N not found". PlaneGCS spells the two differently
   * (`circle_radius` / `arc_radius`); graphics' port has one `circleLike` primitive.
   */
  addRadius(groupId: GroupHandle, circle: EntityHandle, radius: number): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;
    const circleData = group.circles.get(circle);
    const arcData = group.arcs.get(circle);
    if (circleData) {
      group.gcs.push_primitives_and_params([
        { type: "circle_radius" as const, id: `c_${constraintId}`, c_id: circleData.id, radius },
      ]);
    } else if (arcData) {
      group.gcs.push_primitives_and_params([
        { type: "arc_radius" as const, id: `c_${constraintId}`, a_id: arcData.id, radius },
      ]);
    } else throw new Error(`Radius: ${circle} is neither a circle nor an arc`);

    group.constraints.add(constraintId);
    return constraintId;
  }

  /** A point's distance from a line's infinite extension: PlaneGCS's `p2l_distance` with the value (on-line is 0). */
  addPointLineDistance(groupId: GroupHandle, pt: EntityHandle, line: EntityHandle, distance: number): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;
    const lineData = group.lines.get(line);
    const pointData = group.points.get(pt);
    if (!lineData || !pointData) throw new Error("Point-line distance: line or point not found");
    group.gcs.push_primitives_and_params([
      { type: "p2l_distance" as const, id: `c_${constraintId}`, p_id: pointData.pointId, l_id: lineData.id, distance },
    ]);
    group.constraints.add(constraintId);
    return constraintId;
  }

  /** An arc's length along its circle (PlaneGCS's `arc_length`). */
  addArcLength(groupId: GroupHandle, arc: EntityHandle, length: number): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;
    const arcData = group.arcs.get(arc);
    if (!arcData) throw new Error(`Arc length: ${arc} is not an arc`);
    group.gcs.push_primitives_and_params([{ type: "arc_length" as const, id: `c_${constraintId}`, a_id: arcData.id, dist: length }]);
    group.constraints.add(constraintId);
    return constraintId;
  }

  /** A line's direction from its first point to its second, at an angle from the x axis (PlaneGCS's `p2p_angle`). */
  addLineAngle(groupId: GroupHandle, line: EntityHandle, angleRad: number): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;
    const l = group.lines.get(line);
    const p1 = l && group.points.get(l.p1);
    const p2 = l && group.points.get(l.p2);
    if (!p1 || !p2) throw new Error(`Line angle: ${line} is not a line`);
    group.gcs.push_primitives_and_params([{ type: "p2p_angle" as const, id: `c_${constraintId}`, p1_id: p1.pointId, p2_id: p2.pointId, angle: angleRad }]);
    group.constraints.add(constraintId);
    return constraintId;
  }

  /** An ellipse's or elliptical arc's minor radius, held to a value (`radmin` = value). */
  addMinorRadius(groupId: GroupHandle, ellipse: EntityHandle, minorRadius: number): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;
    const rec = group.ellipses.get(ellipse);
    if (!rec) throw new Error(`Minor radius: ${ellipse} is not an ellipse`);
    group.gcs.push_primitives_and_params([
      {
        type: "equal" as const,
        id: `c_${constraintId}`,
        param1: { o_id: rec.id, prop: "radmin" as const },
        param2: minorRadius,
      },
    ]);
    group.constraints.add(constraintId);
    return constraintId;
  }

  addHorizontalDistance(
    groupId: GroupHandle,
    p1: EntityHandle,
    p2: EntityHandle,
    distance: number,
  ): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;

    const pt1 = group.points.get(p1);
    const pt2 = group.points.get(p2);
    if (!pt1 || !pt2) throw new Error("Points not found");

    group.gcs.push_primitives_and_params([
      {
        type: "difference" as const,
        id: `c_${constraintId}`,
        param1: { o_id: pt2.pointId, prop: "x" as const },
        param2: { o_id: pt1.pointId, prop: "x" as const },
        difference: distance,
      },
    ]);

    group.constraints.add(constraintId);
    return constraintId;
  }

  addVerticalDistance(
    groupId: GroupHandle,
    p1: EntityHandle,
    p2: EntityHandle,
    distance: number,
  ): ConstraintHandle {
    const group = this.getGroup(groupId);
    const constraintId = nextGlobalConstraintId++;

    const pt1 = group.points.get(p1);
    const pt2 = group.points.get(p2);
    if (!pt1 || !pt2) throw new Error("Points not found");

    group.gcs.push_primitives_and_params([
      {
        type: "difference" as const,
        id: `c_${constraintId}`,
        param1: { o_id: pt2.pointId, prop: "y" as const },
        param2: { o_id: pt1.pointId, prop: "y" as const },
        difference: distance,
      },
    ]);

    group.constraints.add(constraintId);
    return constraintId;
  }

  solve(groupId: GroupHandle): SolveResult {
    const group = this.getGroup(groupId);

    try {
      // PlaneGCS SolveStatus: 0 Success, 1 Converged, 2 Failed, 3 InvalidSolution.
      const result = group.gcs.solve();
      const solved = result === 0 || result === 1;
      if (solved) group.gcs.apply_solution();

      const primitives = group.gcs.sketch_index.get_primitives();
      for (const [, point] of Array.from(group.points)) {
        const ptData = primitives.find((p: any) => p.id === point.pointId);
        if (ptData && ptData.type === "point") {
          point.x = ptData.x as number;
          point.y = ptData.y as number;
        }
      }

      // Real remaining degrees of freedom + conflict detection from the solver.
      let dof = 0;
      try {
        dof = group.gcs.gcs.dof();
      } catch {
        dof = solved ? 0 : -1;
      }
      let conflicting = false;
      try {
        conflicting = group.gcs.has_gcs_conflicting_constraints();
      } catch {
        conflicting = false;
      }

      let status: SolveResult["status"];
      if (!solved || conflicting) status = "inconsistent";
      else if (dof > 0) status = "under";
      else if (dof < 0) status = "over";
      else status = "ok";

      // WHICH constraints, not only whether. PlaneGCS names them by the ids this class gave them
      // (`c_<handle>`); anything else it lists (an arc's own `rules_…`) is geometry, not a user's
      // constraint, and is not a handle anyone holds.
      return {
        ok: solved && !conflicting,
        dof,
        status,
        conflicting: handlesOf(group.gcs.get_gcs_conflicting_constraints()),
        redundant: handlesOf(group.gcs.get_gcs_redundant_constraints()),
      };
    } catch (error) {
      // A trap (an abort: out of memory) is a solver that did not run, not a sketch that is inconsistent: the module is
      // dead after it, and a build that read "inconsistent" kept the sketch as drawn and passed its checks.
      if (error instanceof WebAssembly.RuntimeError) throw error;
      console.error("[GCS] Solve error:", error);
      return { ok: false, dof: -1, status: "inconsistent", conflicting: [], redundant: [] };
    }
  }
}

/** PlaneGCS constraint ids → the handles `GcsApiImpl` returned. Ids it did not mint are dropped. */
function handlesOf(ids: readonly string[]): ConstraintHandle[] {
  const out: ConstraintHandle[] = [];
  for (const id of ids) {
    const m = /^c_(\d+)$/.exec(id);
    if (m) out.push(Number(m[1]));
  }
  return out;
}
