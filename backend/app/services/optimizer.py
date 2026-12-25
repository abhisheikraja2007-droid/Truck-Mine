import time
from typing import Dict, List, Optional, Tuple
from ortools.graph.python import min_cost_flow
from ortools.sat.python import cp_model
from sqlalchemy.orm import Session

from app.models.equipment import DumpSite, Excavator, Truck
from app.models.optimization import OptimizationParameters
from app.models.road_network import RoadEdge
from app.services.cost_engine import (
    PairCostEvaluation,
    UNAVAILABLE_EXCAVATOR_STATUSES,
    UNAVAILABLE_TRUCK_STATUSES,
    compute_cost_matrix,
)
from app.services.routing_engine import edge_capacity_trucks

COST_SCALE = 10000
MAX_COUPLED_ITERS = 3
GRADE_SLACK_WEIGHT = 5


def solve_min_cost_flow_allocation(
    trucks: List[Truck],
    excavators: List[Excavator],
    evaluations: Dict[Tuple[int, int], PairCostEvaluation],
    excavator_capacity_overrides: Optional[Dict[int, int]] = None,
) -> dict:
    """
    Solve truck-to-excavator allocation using Google OR-Tools Min-Cost Flow.
    Supports multiple trucks assigned to one excavator up to max_queue_capacity.
    """
    start_ts = time.perf_counter()
    op_trucks = [t for t in trucks if t.is_active and t.status not in UNAVAILABLE_TRUCK_STATUSES]
    op_excavators = [
        e for e in excavators
        if e.is_active and e.is_available and e.status not in UNAVAILABLE_EXCAVATOR_STATUSES
    ]

    if not op_trucks:
        return {
            "status": "infeasible",
            "solver": "ortools_min_cost_flow",
            "assignments": {},
            "total_cost": 0.0,
            "duration_ms": round((time.perf_counter() - start_ts) * 1000, 2),
            "explanation": "No operational trucks available for allocation.",
        }

    if not op_excavators:
        return {
            "status": "infeasible",
            "solver": "ortools_min_cost_flow",
            "assignments": {},
            "total_cost": 0.0,
            "duration_ms": round((time.perf_counter() - start_ts) * 1000, 2),
            "explanation": "No operational excavators available to receive trucks.",
        }

    smcf = min_cost_flow.SimpleMinCostFlow()
    source = 0
    truck_offset = 1
    exc_offset = 1 + len(op_trucks)
    sink = exc_offset + len(op_excavators)

    # Source -> Trucks (cap 1, cost 0)
    for idx, _ in enumerate(op_trucks):
        smcf.add_arc_with_capacity_and_unit_cost(source, truck_offset + idx, 1, 0)

    # Trucks -> Excavators (cap 1, scaled cost)
    arc_lookup = []
    for t_idx, truck in enumerate(op_trucks):
        for e_idx, exc in enumerate(op_excavators):
            ev = evaluations.get((truck.id, exc.id))
            if ev and ev.feasible:
                arc_id = smcf.add_arc_with_capacity_and_unit_cost(
                    truck_offset + t_idx,
                    exc_offset + e_idx,
                    1,
                    int(round(ev.normalized_cost * COST_SCALE)),
                )
                arc_lookup.append((arc_id, truck.id, exc.id, ev))

    # Excavators -> Sink (cap max_queue_capacity, cost 0)
    total_exc_cap = 0
    for e_idx, exc in enumerate(op_excavators):
        cap = (
            excavator_capacity_overrides.get(exc.id, exc.max_queue_capacity)
            if excavator_capacity_overrides
            else exc.max_queue_capacity
        )
        cap = max(0, cap)
        total_exc_cap += cap
        smcf.add_arc_with_capacity_and_unit_cost(exc_offset + e_idx, sink, cap, 0)

    if total_exc_cap < len(op_trucks):
        return {
            "status": "infeasible",
            "solver": "ortools_min_cost_flow",
            "assignments": {},
            "total_cost": 0.0,
            "duration_ms": round((time.perf_counter() - start_ts) * 1000, 2),
            "explanation": (
                f"Total excavator queue capacity ({total_exc_cap}) is less than "
                f"operational truck count ({len(op_trucks)})."
            ),
        }

    smcf.set_node_supply(source, len(op_trucks))
    smcf.set_node_supply(sink, -len(op_trucks))

    solve_status = smcf.solve()
    duration_ms = round((time.perf_counter() - start_ts) * 1000, 2)

    if solve_status != smcf.OPTIMAL:
        return {
            "status": "infeasible",
            "solver": "ortools_min_cost_flow",
            "assignments": {},
            "total_cost": 0.0,
            "duration_ms": duration_ms,
            "explanation": "Min-Cost Flow could not find a feasible allocation satisfying all equipment, capacity, and road constraints.",
        }

    assignments: Dict[int, int] = {}
    total_cost = 0.0
    for arc_id, truck_id, exc_id, ev in arc_lookup:
        if smcf.flow(arc_id) == 1:
            assignments[truck_id] = exc_id
            total_cost += ev.normalized_cost

    return {
        "status": "completed",
        "solver": "ortools_min_cost_flow",
        "assignments": assignments,
        "total_cost": round(total_cost, 6),
        "duration_ms": duration_ms,
        "explanation": "Optimal multi-truck allocation found via OR-Tools Min-Cost Flow.",
    }


def solve_cp_sat_allocation(
    trucks: List[Truck],
    excavators: List[Excavator],
    evaluations: Dict[Tuple[int, int], PairCostEvaluation],
    fixed_assignments: Optional[Dict[int, int]] = None,
    timeout_sec: int = 15,
    warm_start_hints: Optional[Dict[int, int]] = None,
    dump_sites: Optional[List[DumpSite]] = None,
    enable_grade_blending: bool = True,
) -> dict:
    start_ts = time.perf_counter()
    op_trucks = [t for t in trucks if t.is_active and t.status not in UNAVAILABLE_TRUCK_STATUSES]
    op_excavators = [
        e for e in excavators
        if e.is_active and e.is_available and e.status not in UNAVAILABLE_EXCAVATOR_STATUSES
    ]

    if not op_trucks or not op_excavators:
        return {
            "status": "infeasible",
            "solver": "ortools_cp_sat",
            "assignments": {},
            "total_cost": 0.0,
            "duration_ms": round((time.perf_counter() - start_ts) * 1000, 2),
            "explanation": "Insufficient operational trucks or excavators for CP-SAT optimization.",
            "achieved_grade_pct": None,
            "grade_blend_deviation": False,
            "grade_blend_message": None,
        }

    model = cp_model.CpModel()
    x: Dict[Tuple[int, int], cp_model.IntVar] = {}

    for truck in op_trucks:
        for exc in op_excavators:
            ev = evaluations.get((truck.id, exc.id))
            if ev and ev.feasible:
                var = model.NewBoolVar(f"x_t{truck.id}_e{exc.id}")
                x[(truck.id, exc.id)] = var
                if warm_start_hints is not None:
                    model.AddHint(var, 1 if warm_start_hints.get(truck.id) == exc.id else 0)

    for truck in op_trucks:
        vars_for_truck = [x[(truck.id, exc.id)] for exc in op_excavators if (truck.id, exc.id) in x]
        if not vars_for_truck:
            return {
                "status": "infeasible",
                "solver": "ortools_cp_sat",
                "assignments": {},
                "total_cost": 0.0,
                "duration_ms": round((time.perf_counter() - start_ts) * 1000, 2),
                "explanation": f"Truck {truck.truck_code} has no feasible excavator under current constraints.",
                "achieved_grade_pct": None,
                "grade_blend_deviation": False,
                "grade_blend_message": None,
            }
        model.Add(sum(vars_for_truck) == 1)

    for exc in op_excavators:
        vars_for_exc = [x[(truck.id, exc.id)] for truck in op_trucks if (truck.id, exc.id) in x]
        if vars_for_exc:
            model.Add(sum(vars_for_exc) <= exc.max_queue_capacity)

    if fixed_assignments:
        for truck_id, exc_id in fixed_assignments.items():
            if (truck_id, exc_id) in x:
                model.Add(x[(truck_id, exc_id)] == 1)
            else:
                return {
                    "status": "infeasible",
                    "solver": "ortools_cp_sat",
                    "assignments": {},
                    "total_cost": 0.0,
                    "duration_ms": round((time.perf_counter() - start_ts) * 1000, 2),
                    "explanation": f"Preserved assignment (Truck ID {truck_id} -> Excavator ID {exc_id}) is no longer feasible.",
                    "achieved_grade_pct": None,
                    "grade_blend_deviation": False,
                    "grade_blend_message": None,
                }

    obj_terms = [
        var * int(round(evaluations[(t_id, e_id)].normalized_cost * COST_SCALE))
        for (t_id, e_id), var in x.items()
    ]

    blending_crushers = []
    if enable_grade_blending and dump_sites:
        ore_excs = [
            e for e in op_excavators
            if (getattr(e, "material_type", "ORE") or "ORE").upper() == "ORE"
            and getattr(e, "ore_grade_pct", None) is not None
        ]
        for ds in dump_sites:
            g_min = getattr(ds, "target_grade_min", None)
            g_max = getattr(ds, "target_grade_max", None)
            if not ds.is_active or g_min is None or g_max is None or not ore_excs:
                continue
            max_slack = int(sum(t.payload_capacity_tonnes for t in op_trucks) * 10000) + 1
            s_low = model.NewIntVar(0, max_slack, f"grade_s_low_d{ds.id}")
            s_high = model.NewIntVar(0, max_slack, f"grade_s_high_d{ds.id}")

            low_terms = []
            high_terms = []
            for truck in op_trucks:
                for exc in ore_excs:
                    if (truck.id, exc.id) not in x:
                        continue
                    coeff_low = int(round(100.0 * truck.payload_capacity_tonnes * (exc.ore_grade_pct - g_min)))
                    coeff_high = int(round(100.0 * truck.payload_capacity_tonnes * (exc.ore_grade_pct - g_max)))
                    low_terms.append(coeff_low * x[(truck.id, exc.id)])
                    high_terms.append(coeff_high * x[(truck.id, exc.id)])

            if low_terms:
                model.Add(sum(low_terms) + s_low >= 0)
                model.Add(sum(high_terms) - s_high <= 0)
                obj_terms.append(GRADE_SLACK_WEIGHT * (s_low + s_high))
                blending_crushers.append((ds, g_min, g_max, s_low, s_high, ore_excs))

    model.Minimize(sum(obj_terms))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = float(max(1, timeout_sec))
    status = solver.Solve(model)
    duration_ms = round((time.perf_counter() - start_ts) * 1000, 2)

    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return {
            "status": "infeasible",
            "solver": "ortools_cp_sat",
            "assignments": {},
            "total_cost": 0.0,
            "duration_ms": duration_ms,
            "explanation": "CP-SAT could not find a feasible solution with the current fixed-assignment and capacity constraints.",
            "achieved_grade_pct": None,
            "grade_blend_deviation": False,
            "grade_blend_message": None,
        }

    assignments: Dict[int, int] = {}
    total_cost = 0.0
    for (t_id, e_id), var in x.items():
        if solver.Value(var) == 1:
            assignments[t_id] = e_id
            total_cost += evaluations[(t_id, e_id)].normalized_cost

    achieved_grade_pct = None
    grade_blend_deviation = False
    grade_blend_message = None
    truck_by_id = {t.id: t for t in op_trucks}
    exc_by_id = {e.id: e for e in op_excavators}
    if blending_crushers:
        ds, g_min, g_max, s_low, s_high, _ = blending_crushers[0]
        num = 0.0
        den = 0.0
        for tid, eid in assignments.items():
            exc = exc_by_id.get(eid)
            tr = truck_by_id.get(tid)
            if exc and tr and (getattr(exc, "material_type", "ORE") or "ORE").upper() == "ORE" and exc.ore_grade_pct is not None:
                num += tr.payload_capacity_tonnes * exc.ore_grade_pct
                den += tr.payload_capacity_tonnes
        if den > 0:
            achieved_grade_pct = round(num / den, 2)
            if solver.Value(s_low) > 0 or solver.Value(s_high) > 0 or achieved_grade_pct < g_min or achieved_grade_pct > g_max:
                grade_blend_deviation = True
                grade_blend_message = (
                    f"Grade Blend Deviation ({ds.site_code}): Achieved {achieved_grade_pct:.2f}% Fe "
                    f"vs target [{g_min:.1f}%–{g_max:.1f}%]."
                )

    return {
        "status": "completed",
        "solver": "ortools_cp_sat",
        "assignments": assignments,
        "total_cost": round(total_cost, 6),
        "duration_ms": duration_ms,
        "explanation": "Feasible constrained allocation found via OR-Tools CP-SAT.",
        "achieved_grade_pct": achieved_grade_pct,
        "grade_blend_deviation": grade_blend_deviation,
        "grade_blend_message": grade_blend_message,
    }


def project_edge_flows(
    assignments: Dict[int, int],
    evaluations: Dict[Tuple[int, int], PairCostEvaluation],
) -> Dict[int, int]:
    flows: Dict[int, int] = {}
    for tid, eid in assignments.items():
        ev = evaluations.get((tid, eid))
        if not ev or not ev.route_edge_path:
            continue
        for edge_id in ev.route_edge_path:
            flows[edge_id] = flows.get(edge_id, 0) + 1
    return flows


def solve_coupled_cp_sat_allocation(
    db: Session,
    trucks: List[Truck],
    excavators: List[Excavator],
    params: OptimizationParameters,
    fixed_assignments: Optional[Dict[int, int]] = None,
    initial_evaluations: Optional[Dict[Tuple[int, int], PairCostEvaluation]] = None,
    dump_sites: Optional[List[DumpSite]] = None,
    max_iters: Optional[int] = None,
    use_lookahead: bool = True,
    enable_grade_blending: bool = True,
) -> Tuple[dict, Dict[Tuple[int, int], PairCostEvaluation]]:
    op_truck_count = sum(1 for t in trucks if t.is_active and t.status not in UNAVAILABLE_TRUCK_STATUSES)
    iter_limit = max_iters if max_iters is not None else (2 if op_truck_count >= 100 else MAX_COUPLED_ITERS)
    active_dumps = dump_sites if dump_sites is not None else db.query(DumpSite).filter(DumpSite.is_active == True).all()

    evaluations = initial_evaluations
    if evaluations is None:
        evaluations, _ = compute_cost_matrix(trucks, excavators, params, db, use_lookahead=use_lookahead)

    prev_assignments: Optional[Dict[int, int]] = None
    best_result: dict = {}
    best_evaluations = evaluations
    best_score = float("inf")
    damped_flows: Dict[int, float] = {}
    projected_flows: Dict[int, int] = {}
    iterations_run = 0
    edge_map = {e.id: e for e in db.query(RoadEdge).all()}

    def _realized_bpr_score(assigns: Dict[int, int], evals: Dict[Tuple[int, int], PairCostEvaluation], flows: Dict[int, int]) -> float:
        score = 0.0
        for tid, eid in assigns.items():
            ev = evals.get((tid, eid))
            if not ev:
                continue
            bpr_extra = 0.0
            for edge_id in ev.route_edge_path:
                v_e = flows.get(edge_id, 0)
                ed = edge_map.get(edge_id)
                if ed and v_e > 1:
                    cap = edge_capacity_trucks(ed)
                    bpr_extra += 0.15 * ((v_e / max(cap, 1.0)) ** 4.0)
            score += ev.normalized_cost + bpr_extra
        return score

    for it in range(max(1, iter_limit)):
        iterations_run = it + 1
        res = solve_cp_sat_allocation(
            trucks=trucks,
            excavators=excavators,
            evaluations=evaluations,
            fixed_assignments=fixed_assignments,
            timeout_sec=params.optimization_timeout_sec,
            warm_start_hints=prev_assignments,
            dump_sites=active_dumps,
            enable_grade_blending=enable_grade_blending,
        )
        if res["status"] != "completed":
            if not best_result:
                best_result = res
            break

        curr_assignments = res["assignments"]
        projected_flows = project_edge_flows(curr_assignments, evaluations)
        score = _realized_bpr_score(curr_assignments, evaluations, projected_flows)
        if score < best_score:
            best_score = score
            best_result = res
            best_result["projected_edge_flows"] = projected_flows
            best_evaluations = evaluations

        if prev_assignments is not None and curr_assignments == prev_assignments:
            break
        prev_assignments = curr_assignments

        if it + 1 < iter_limit:
            all_eids = set(damped_flows.keys()) | set(projected_flows.keys())
            alpha = 1.0 / (it + 1)
            for eid in all_eids:
                damped_flows[eid] = (1.0 - alpha) * damped_flows.get(eid, 0.0) + alpha * float(projected_flows.get(eid, 0))
            congested_flows = {eid: max(2, int(round(v))) for eid, v in damped_flows.items() if v > 1.0}
            if not congested_flows:
                break
            evaluations, _ = compute_cost_matrix(
                trucks,
                excavators,
                params,
                db,
                projected_edge_flows=congested_flows,
                use_lookahead=use_lookahead,
            )

    final_flows = best_result.get("projected_edge_flows", projected_flows)
    peak_saturation = 0.0
    for eid, v_e in final_flows.items():
        ed = edge_map.get(eid)
        if ed:
            cap = edge_capacity_trucks(ed)
            peak_saturation = max(peak_saturation, v_e / max(cap, 1.0))

    best_result["coupled_iterations"] = iterations_run
    best_result["projected_edge_flows"] = final_flows
    best_result["peak_edge_saturation"] = round(peak_saturation, 3)
    return best_result, best_evaluations


def run_initial_allocation(
    db: Session,
    params: OptimizationParameters,
    use_cp_sat: bool = False,
) -> dict:
    """Compute cost matrix and run initial fleet-wide allocation."""
    trucks = db.query(Truck).filter(Truck.is_active == True).all()
    excavators = db.query(Excavator).filter(Excavator.is_active == True).all()

    evaluations, infeasibility_notes = compute_cost_matrix(trucks, excavators, params, db)
    if use_cp_sat:
        result = solve_cp_sat_allocation(
            trucks=trucks,
            excavators=excavators,
            evaluations=evaluations,
            timeout_sec=params.optimization_timeout_sec,
        )
    else:
        result = solve_min_cost_flow_allocation(
            trucks=trucks,
            excavators=excavators,
            evaluations=evaluations,
        )

    result["evaluations"] = evaluations
    result["infeasibility_notes"] = infeasibility_notes
    result["trucks"] = trucks
    result["excavators"] = excavators
    return result
