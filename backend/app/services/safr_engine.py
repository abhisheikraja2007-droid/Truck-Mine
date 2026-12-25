import json
import time
from typing import Any, Dict, List, Optional, Set, Tuple
from sqlalchemy.orm import Session

from app.core.security import record_audit_log
from app.models.equipment import DumpSite, Excavator, Truck
from app.models.optimization import (
    AssignmentHistory,
    DispatchApproval,
    OptimizationParameters,
    OptimizationRecommendation,
    OptimizationRun,
    TruckAssignment,
)
from app.models.road_network import RouteHistory
from app.models.user import User
from app.services.cost_engine import (
    PairCostEvaluation,
    UNAVAILABLE_EXCAVATOR_STATUSES,
    UNAVAILABLE_TRUCK_STATUSES,
    compute_cost_matrix,
)
from app.services.intersection import schedule_intersection_reservations
from app.services.optimizer import solve_coupled_cp_sat_allocation, solve_cp_sat_allocation
from app.services.routing_engine import RoadNetworkRouter


def identify_affected_fleet(
    trucks: List[Truck],
    excavators: List[Excavator],
    evaluations: Dict[Tuple[int, int], PairCostEvaluation],
    disrupted_truck_ids: Optional[List[int]] = None,
    disrupted_excavator_ids: Optional[List[int]] = None,
    blocked_edge_ids: Optional[List[int]] = None,
) -> Tuple[Set[int], Set[int], Dict[int, str]]:
    """
    Step 2 of SAFR: Identify directly/indirectly affected trucks vs unaffected trucks.
    Returns (affected_truck_ids, unaffected_truck_ids, reason_by_truck_id).
    """
    disrupted_trucks = set(disrupted_truck_ids or [])
    disrupted_excs = set(disrupted_excavator_ids or [])
    blocked_edges = set(blocked_edge_ids or [])

    for exc in excavators:
        if not exc.is_active or not exc.is_available or exc.status in UNAVAILABLE_EXCAVATOR_STATUSES:
            disrupted_excs.add(exc.id)

    affected: Set[int] = set()
    unaffected: Set[int] = set()
    reasons: Dict[int, str] = {}

    for truck in trucks:
        if not truck.is_active or truck.status in UNAVAILABLE_TRUCK_STATUSES or truck.id in disrupted_trucks:
            if truck.id in disrupted_trucks:
                reasons[truck.id] = f"Truck {truck.truck_code} directly disrupted ({truck.status})."
            continue

        if truck.assigned_excavator_id in disrupted_excs:
            affected.add(truck.id)
            reasons[truck.id] = (
                f"Assigned excavator (ID {truck.assigned_excavator_id}) is unavailable/disrupted."
            )
            continue

        if truck.assigned_excavator_id is None:
            affected.add(truck.id)
            reasons[truck.id] = "Truck currently unassigned and available for dispatch."
            continue

        if blocked_edges and truck.current_route_json:
            try:
                route_data = json.loads(truck.current_route_json)
                edge_path = set(route_data.get("edge_path", []))
                if edge_path.intersection(blocked_edges):
                    affected.add(truck.id)
                    reasons[truck.id] = "Current route passes through a blocked/closed road segment."
                    continue
            except Exception:
                pass

        ev = evaluations.get((truck.id, truck.assigned_excavator_id))
        if not ev or not ev.feasible:
            affected.add(truck.id)
            reasons[truck.id] = ev.infeasibility_reason if ev else "Current assignment is no longer feasible."
            continue

        unaffected.add(truck.id)
        reasons[truck.id] = "Unaffected by disruption; existing assignment preserved."

    return affected, unaffected, reasons


def run_safr_reoptimization(
    db: Session,
    params: OptimizationParameters,
    triggered_by_user: Optional[str] = None,
    triggered_by_event_id: Optional[int] = None,
    disrupted_truck_ids: Optional[List[int]] = None,
    disrupted_excavator_ids: Optional[List[int]] = None,
    blocked_edge_ids: Optional[List[int]] = None,
    force_expand: bool = False,
) -> OptimizationRun:
    """
    Execute Stability-Aware Affected-Fleet Reoptimization (SAFR):
    1. Identify affected vs unaffected fleet.
    2. Preserve unaffected assignments initially.
    3. Optimize affected trucks using OR-Tools CP-SAT with reassignment penalty.
    4. Expand to wider fleet if restricted optimization is infeasible or exceeds waiting thresholds.
    5. Generate OptimizationRun & OptimizationRecommendation records.
    """
    start_ts = time.perf_counter()
    trucks = db.query(Truck).filter(Truck.is_active == True).all()
    excavators = db.query(Excavator).filter(Excavator.is_active == True).all()
    dump_sites = db.query(DumpSite).filter(DumpSite.is_active == True).all()
    truck_map = {t.id: t for t in trucks}

    evaluations, _ = compute_cost_matrix(trucks, excavators, params, db)
    affected_ids, unaffected_ids, reasons = identify_affected_fleet(
        trucks=trucks,
        excavators=excavators,
        evaluations=evaluations,
        disrupted_truck_ids=disrupted_truck_ids,
        disrupted_excavator_ids=disrupted_excavator_ids,
        blocked_edge_ids=blocked_edge_ids,
    )

    fixed_assignments = {
        tid: truck_map[tid].assigned_excavator_id
        for tid in unaffected_ids
        if truck_map[tid].assigned_excavator_id is not None
    }

    expanded_to_full_fleet = False
    expansion_reason: Optional[str] = None

    if not force_expand:
        restricted_result, evaluations = solve_coupled_cp_sat_allocation(
            db=db,
            trucks=trucks,
            excavators=excavators,
            params=params,
            fixed_assignments=fixed_assignments,
            initial_evaluations=evaluations,
            dump_sites=dump_sites,
        )
    else:
        restricted_result = {"status": "infeasible", "explanation": "Manual expansion requested."}

    needs_expansion = restricted_result["status"] != "completed"
    if not needs_expansion:
        max_wait = max(
            (
                evaluations[(tid, eid)].waiting_time_min
                for tid, eid in restricted_result["assignments"].items()
                if (tid, eid) in evaluations
            ),
            default=0.0,
        )
        if max_wait > params.max_acceptable_waiting_min:
            needs_expansion = True
            expansion_reason = (
                f"Preserving all unaffected assignments resulted in max waiting time {max_wait:.1f} min "
                f"(exceeds threshold {params.max_acceptable_waiting_min:.1f} min). Expanded to wider fleet."
            )
    else:
        expansion_reason = (
            f"Restricted optimization preserving all {len(unaffected_ids)} unaffected trucks was infeasible: "
            f"{restricted_result.get('explanation', '')}. Expanded to full operational fleet."
        )

    final_result = restricted_result
    if needs_expansion:
        expanded_result, evaluations = solve_coupled_cp_sat_allocation(
            db=db,
            trucks=trucks,
            excavators=excavators,
            params=params,
            fixed_assignments=None,
            initial_evaluations=evaluations,
            dump_sites=dump_sites,
        )
        if expanded_result["status"] == "completed":
            final_result = expanded_result
            expanded_to_full_fleet = True
        else:
            duration_ms = round((time.perf_counter() - start_ts) * 1000, 2)
            run = OptimizationRun(
                run_type="safr_reallocation",
                solver_used="ortools_cp_sat",
                status="infeasible",
                triggered_by_event_id=triggered_by_event_id,
                triggered_by_user=triggered_by_user or "system",
                parameter_version=params.version,
                affected_truck_ids=sorted(list(affected_ids)),
                preserved_truck_ids=[],
                expanded_to_full_fleet=True,
                expansion_reason=expansion_reason,
                assignments_changed_count=0,
                execution_duration_ms=duration_ms,
                infeasibility_explanation=expanded_result.get("explanation"),
                approval_status="Pending",
            )
            db.add(run)
            db.commit()
            db.refresh(run)
            return run

    new_assignments: Dict[int, int] = final_result["assignments"]
    preserved_final: List[int] = []
    changed_count = 0
    waiting_diff = 0.0
    travel_diff = 0.0
    fuel_diff = 0.0

    for tid, new_eid in new_assignments.items():
        truck = truck_map[tid]
        old_eid = truck.assigned_excavator_id
        new_ev = evaluations[(tid, new_eid)]
        if old_eid == new_eid:
            preserved_final.append(tid)
        else:
            changed_count += 1
            if old_eid and (tid, old_eid) in evaluations and evaluations[(tid, old_eid)].feasible:
                old_ev = evaluations[(tid, old_eid)]
                waiting_diff += new_ev.waiting_time_min - old_ev.waiting_time_min
                travel_diff += new_ev.travel_time_min - old_ev.travel_time_min
                fuel_diff += new_ev.fuel_liters - old_ev.fuel_liters

    duration_ms = round((time.perf_counter() - start_ts) * 1000, 2)
    advisory_violations = []
    if final_result.get("grade_blend_deviation") and final_result.get("grade_blend_message"):
        advisory_violations.append(final_result["grade_blend_message"])

    run = OptimizationRun(
        run_type="safr_reallocation",
        solver_used=final_result["solver"],
        status="completed",
        triggered_by_event_id=triggered_by_event_id,
        triggered_by_user=triggered_by_user or "system",
        parameter_version=params.version,
        affected_truck_ids=sorted(list(affected_ids)),
        preserved_truck_ids=sorted(preserved_final),
        expanded_to_full_fleet=expanded_to_full_fleet,
        expansion_reason=expansion_reason,
        assignments_changed_count=changed_count,
        total_cost=final_result["total_cost"],
        expected_waiting_diff_min=round(waiting_diff, 2),
        expected_travel_diff_min=round(travel_diff, 2),
        estimated_fuel_impact_liters=round(fuel_diff, 2),
        execution_duration_ms=duration_ms,
        constraint_violations=advisory_violations,
        approval_status="Pending",
    )
    db.add(run)
    db.flush()

    for tid, new_eid in new_assignments.items():
        truck = truck_map[tid]
        old_eid = truck.assigned_excavator_id
        ev = evaluations[(tid, new_eid)]
        is_changed = old_eid != new_eid
        if is_changed:
            rec_reason = reasons.get(tid, "Reallocated to minimize disruption and operational cost.")
            if expanded_to_full_fleet and tid in unaffected_ids:
                rec_reason = f"Reallocated during fleet-wide expansion: {expansion_reason}"
        else:
            rec_reason = reasons.get(tid, "Existing assignment preserved (stability-aware).")

        db.add(
            OptimizationRecommendation(
                optimization_run_id=run.id,
                truck_id=tid,
                previous_excavator_id=old_eid,
                recommended_excavator_id=new_eid,
                is_affected=(tid in affected_ids),
                is_changed=is_changed,
                distance_km=ev.distance_km,
                estimated_travel_min=ev.travel_time_min,
                estimated_queue_min=ev.waiting_time_min,
                estimated_fuel_liters=ev.fuel_liters,
                assignment_cost=ev.normalized_cost,
                reason=rec_reason[:255],
            )
        )

    db.commit()
    db.refresh(run)
    return run


def validate_allocation_safety(
    db: Session,
    recommendations: List[OptimizationRecommendation],
    manual_overrides: Optional[Dict[int, int]] = None,
) -> List[str]:
    """
    Validate all safety & hard operational constraints before applying any allocation:
    - Truck active and operational
    - Excavator active, available, and operational
    - Payload capacity <= excavator loading capacity
    - Excavator max queue capacity respected
    - Road network reachability (no closed/restricted roads)
    """
    overrides = {int(k): int(v) for k, v in (manual_overrides or {}).items()}
    trucks = {t.id: t for t in db.query(Truck).all()}
    excavators = {e.id: e for e in db.query(Excavator).all()}
    router = RoadNetworkRouter(db)
    violations: List[str] = []
    exc_counts: Dict[int, int] = {}

    for rec in recommendations:
        target_exc_id = overrides.get(rec.truck_id, rec.recommended_excavator_id)
        truck = trucks.get(rec.truck_id)
        exc = excavators.get(target_exc_id) if target_exc_id else None

        if not truck or not truck.is_active or truck.status in UNAVAILABLE_TRUCK_STATUSES:
            violations.append(f"Truck ID {rec.truck_id} is unavailable or inactive.")
            continue

        if not exc or not exc.is_active or not exc.is_available or exc.status in UNAVAILABLE_EXCAVATOR_STATUSES:
            violations.append(f"Target Excavator ID {target_exc_id} is unavailable or inactive.")
            continue

        if truck.payload_capacity_tonnes > exc.loading_capacity_tonnes:
            violations.append(
                f"Capacity safety violation: {truck.truck_code} ({truck.payload_capacity_tonnes}t) > "
                f"{exc.excavator_code} ({exc.loading_capacity_tonnes}t)."
            )

        exc_counts[exc.id] = exc_counts.get(exc.id, 0) + 1
        if exc_counts[exc.id] > exc.max_queue_capacity:
            violations.append(
                f"Queue capacity violation on {exc.excavator_code}: {exc_counts[exc.id]} > {exc.max_queue_capacity}."
            )

        if truck.current_node_id and exc.node_id and len(router.nodes) > 0:
            route_res = router.find_shortest_path(truck.current_node_id, exc.node_id)
            if not route_res["reachable"]:
                violations.append(
                    f"Road safety violation for {truck.truck_code} -> {exc.excavator_code}: {route_res['reason']}"
                )

    return violations


def _recalculate_route_and_reservations(
    db: Session,
    truck: Truck,
    exc: Excavator,
    router: RoadNetworkRouter,
) -> Optional[dict]:
    """Recalculate A* path and intersection reservations for a truck after assignment update."""
    if not (truck.current_node_id and exc.node_id and len(router.nodes) > 0):
        return None

    route_res = router.find_shortest_path(truck.current_node_id, exc.node_id)
    if not route_res["reachable"]:
        return route_res

    truck.current_route_json = json.dumps(route_res)
    db.add(
        RouteHistory(
            truck_id=truck.id,
            from_node_id=truck.current_node_id,
            to_node_id=exc.node_id,
            node_path=route_res["node_path"],
            edge_path=route_res["edge_path"],
            total_distance_km=route_res["total_distance_km"],
            estimated_travel_min=route_res["estimated_travel_min"],
            congestion_penalty=route_res["congestion_penalty_min"],
        )
    )
    if route_res["node_path"]:
        seg_times = [
            router.graph[u][v]["weight"]
            for u, v in zip(route_res["node_path"][:-1], route_res["node_path"][1:])
        ]
        schedule_intersection_reservations(
            db=db,
            truck_id=truck.id,
            node_path=route_res["node_path"],
            edge_path=route_res["edge_path"],
            segment_travel_minutes=seg_times,
        )
    return route_res


def _notify_reallocation_applied(
    run: OptimizationRun,
    driver_updates: List[Dict[str, Any]],
    comparison: Optional[Dict[str, Any]],
    is_auto: bool,
) -> None:
    from app.api.ws import ws_manager

    for upd in driver_updates:
        if upd.get("is_changed") or upd.get("is_affected"):
            ws_manager.send_to_truck_sync(
                upd["truck_id"],
                "driver_dispatch_updated",
                {
                    "run_id": run.id,
                    "automatic": is_auto,
                    "truck_id": upd["truck_id"],
                    "truck_code": upd["truck_code"],
                    "previous_excavator_id": upd["previous_excavator_id"],
                    "excavator_id": upd["new_excavator_id"],
                    "excavator_code": upd["new_excavator_code"],
                    "excavator_location": upd["new_excavator_location"],
                    "route": upd["route"],
                    "reason": upd["reason"],
                },
            )

    ws_manager.send_to_roles_sync(
        ["administrator", "fleet_manager", "dispatcher", "viewer"],
        "reallocation_auto_applied" if is_auto else "reallocation_approved",
        {
            "run_id": run.id,
            "run_type": run.run_type,
            "automatic": is_auto,
            "assignments_changed_count": run.assignments_changed_count,
            "preserved_count": len(run.preserved_truck_ids or []),
            "affected_truck_ids": run.affected_truck_ids or [],
            "performance_comparison": comparison,
        },
    )


def apply_reallocation_decision(
    db: Session,
    run: OptimizationRun,
    decision: str,  # Approved, Rejected
    user: User,
    notes: Optional[str] = None,
    manual_overrides: Optional[Dict[int, int]] = None,
    is_auto: bool = False,
    comparison_details: Optional[Dict[str, Any]] = None,
    notify: bool = True,
) -> OptimizationRun:
    """
    Validate safety constraints, apply allocation decision (automatic or manual),
    recalculate A* routes & intersection reservations, record full audit trail,
    and push WebSocket notifications to affected drivers and fleet managers.
    """
    if run.approval_status in ("Approved", "Rejected"):
        raise ValueError(f"Optimization run {run.id} has already been {run.approval_status}.")
    if decision == "Approved" and run.status != "completed":
        raise ValueError(f"Cannot approve optimization run {run.id} with status '{run.status}'.")

    recommendations = (
        db.query(OptimizationRecommendation)
        .filter(OptimizationRecommendation.optimization_run_id == run.id)
        .all()
    )

    driver_updates: List[Dict[str, Any]] = []
    if decision == "Approved":
        violations = validate_allocation_safety(db, recommendations, manual_overrides=manual_overrides)
        if violations:
            run.constraint_violations = violations
            raise ValueError(f"Safety/constraint validation failed: {'; '.join(violations)}")

        overrides = {int(k): int(v) for k, v in (manual_overrides or {}).items()}
        router = RoadNetworkRouter(db)
        exc_map = {e.id: e for e in db.query(Excavator).all()}

        for rec in recommendations:
            target_exc_id = overrides.get(rec.truck_id, rec.recommended_excavator_id)
            truck = db.query(Truck).filter(Truck.id == rec.truck_id).first()
            target_exc = exc_map.get(target_exc_id) if target_exc_id else None
            if not truck or not target_exc_id or not target_exc:
                continue

            prev_exc_id = truck.assigned_excavator_id
            truck.assigned_excavator_id = target_exc_id
            if truck.status == "Available":
                truck.status = "Assigned"

            existing_assign = db.query(TruckAssignment).filter(TruckAssignment.truck_id == truck.id).first()
            if existing_assign:
                existing_assign.excavator_id = target_exc_id
                existing_assign.optimization_run_id = run.id
                existing_assign.assignment_cost = rec.assignment_cost
                existing_assign.estimated_travel_min = rec.estimated_travel_min
                existing_assign.estimated_waiting_min = rec.estimated_queue_min
                existing_assign.estimated_fuel_liters = rec.estimated_fuel_liters
            else:
                db.add(
                    TruckAssignment(
                        truck_id=truck.id,
                        excavator_id=target_exc_id,
                        optimization_run_id=run.id,
                        assignment_cost=rec.assignment_cost,
                        estimated_travel_min=rec.estimated_travel_min,
                        estimated_waiting_min=rec.estimated_queue_min,
                        estimated_fuel_liters=rec.estimated_fuel_liters,
                    )
                )

            db.add(
                AssignmentHistory(
                    truck_id=truck.id,
                    previous_excavator_id=prev_exc_id,
                    new_excavator_id=target_exc_id,
                    optimization_run_id=run.id,
                    reason=rec.reason,
                    changed_by=f"auto:{user.username}" if is_auto else user.username,
                    was_preserved=(prev_exc_id == target_exc_id),
                )
            )

            route_res = _recalculate_route_and_reservations(db, truck, target_exc, router)
            driver_updates.append(
                {
                    "truck_id": truck.id,
                    "truck_code": truck.truck_code,
                    "previous_excavator_id": prev_exc_id,
                    "new_excavator_id": target_exc_id,
                    "new_excavator_code": target_exc.excavator_code,
                    "new_excavator_location": target_exc.location_name,
                    "is_changed": (prev_exc_id != target_exc_id),
                    "is_affected": rec.is_affected,
                    "route": route_res,
                    "reason": rec.reason,
                }
            )
        run.approval_status = "Approved"
    elif decision == "Rejected":
        run.approval_status = "Rejected"
    else:
        raise ValueError("Decision must be 'Approved' or 'Rejected'.")

    db.add(
        DispatchApproval(
            optimization_run_id=run.id,
            decision=decision,
            decided_by_user_id=user.id,
            notes=notes,
            manual_overrides=manual_overrides,
        )
    )
    db.commit()
    db.refresh(run)

    audit_action = (
        f"reallocation_auto_{decision.lower()}"
        if is_auto
        else f"reallocation_{decision.lower()}"
    )
    record_audit_log(
        db=db,
        action=audit_action,
        resource_type="optimization_run",
        resource_id=str(run.id),
        user=user,
        details={
            "notes": notes,
            "manual_overrides": manual_overrides,
            "automatic": is_auto,
            "performance_comparison": comparison_details,
            "changes": [
                {
                    "truck_id": d["truck_id"],
                    "truck_code": d["truck_code"],
                    "previous_excavator_id": d["previous_excavator_id"],
                    "new_excavator_id": d["new_excavator_id"],
                    "reason": d["reason"],
                }
                for d in driver_updates
                if d["is_changed"]
            ],
        },
    )

    if notify and decision == "Approved":
        _notify_reallocation_applied(run, driver_updates, comparison_details, is_auto)

    return run


def evaluate_and_auto_apply_reallocation(
    db: Session,
    run: OptimizationRun,
    user: User,
    params: OptimizationParameters,
    force_apply: bool = False,
) -> OptimizationRun:
    """
    Evaluate a completed SAFR run against the current allocation and safety constraints,
    automatically approving & applying it when it resolves infeasibility or strictly improves
    the configured operational objective (accounting for reassignment penalties).
    """
    from app.api.ws import ws_manager

    if run.status != "completed":
        record_audit_log(
            db=db,
            action="reallocation_auto_skipped_infeasible",
            resource_type="optimization_run",
            resource_id=str(run.id),
            user=user,
            details={"status": run.status, "explanation": run.infeasibility_explanation},
        )
        ws_manager.send_to_roles_sync(
            ["administrator", "fleet_manager", "dispatcher", "viewer"],
            "reallocation_infeasible",
            {"run_id": run.id, "explanation": run.infeasibility_explanation},
        )
        return run

    recommendations = (
        db.query(OptimizationRecommendation)
        .filter(OptimizationRecommendation.optimization_run_id == run.id)
        .all()
    )

    # 1. Safety & operational constraint validation
    violations = validate_allocation_safety(db, recommendations)
    if violations:
        run.constraint_violations = violations
        db.commit()
        return apply_reallocation_decision(
            db=db,
            run=run,
            decision="Rejected",
            user=user,
            notes=f"Auto-rejected due to safety/constraint violations: {'; '.join(violations)}",
            is_auto=True,
            comparison_details={"safety_violations": violations},
            notify=False,
        )

    # 2. Compare proposed objective vs current operational allocation (including reassignment penalties)
    trucks = db.query(Truck).filter(Truck.is_active == True).all()
    excavators = db.query(Excavator).filter(Excavator.is_active == True).all()
    dump_sites = db.query(DumpSite).filter(DumpSite.is_active == True).all()
    evals, _ = compute_cost_matrix(trucks, excavators, params, db)

    has_invalid_current = any(
        rec.previous_excavator_id is None
        or (rec.truck_id, rec.previous_excavator_id) not in evals
        or not evals[(rec.truck_id, rec.previous_excavator_id)].feasible
        for rec in recommendations
    )

    exc_map = {e.id: e for e in excavators}
    truck_map = {t.id: t for t in trucks}

    def _grade_deviation(assign_pairs: List[Tuple[int, Optional[int]]]) -> float:
        dev = 0.0
        for ds in dump_sites:
            if not ds.is_active or ds.target_grade_min is None or ds.target_grade_max is None:
                continue
            num, den = 0.0, 0.0
            for tid, eid in assign_pairs:
                tr = truck_map.get(tid)
                ex = exc_map.get(eid) if eid else None
                if tr and ex and (getattr(ex, "material_type", "ORE") or "ORE").upper() == "ORE" and ex.ore_grade_pct is not None:
                    num += tr.payload_capacity_tonnes * ex.ore_grade_pct
                    den += tr.payload_capacity_tonnes
            if den > 0:
                g = num / den
                if g < ds.target_grade_min:
                    dev += ds.target_grade_min - g
                elif g > ds.target_grade_max:
                    dev += g - ds.target_grade_max
        return round(dev, 4)

    curr_grade_dev = _grade_deviation([(r.truck_id, r.previous_excavator_id) for r in recommendations])
    prop_grade_dev = _grade_deviation([(r.truck_id, r.recommended_excavator_id) for r in recommendations])
    improves_grade_blend = prop_grade_dev < curr_grade_dev - 1e-4

    current_total_cost = sum(
        evals[(rec.truck_id, rec.previous_excavator_id)].normalized_cost
        for rec in recommendations
        if rec.previous_excavator_id
        and (rec.truck_id, rec.previous_excavator_id) in evals
        and evals[(rec.truck_id, rec.previous_excavator_id)].feasible
    )
    proposed_total_cost = sum(
        evals[(rec.truck_id, rec.recommended_excavator_id)].normalized_cost
        for rec in recommendations
        if rec.recommended_excavator_id
        and (rec.truck_id, rec.recommended_excavator_id) in evals
        and evals[(rec.truck_id, rec.recommended_excavator_id)].feasible
    )

    changed_recs = [r for r in recommendations if r.is_changed]
    cost_improvement = round(current_total_cost - proposed_total_cost, 6)

    comparison = {
        "resolves_infeasibility": has_invalid_current,
        "improves_grade_blend": improves_grade_blend,
        "previous_total_cost": round(current_total_cost, 6),
        "new_total_cost": round(proposed_total_cost, 6),
        "cost_improvement": cost_improvement,
        "assignments_changed": len(changed_recs),
        "preserved_count": len(recommendations) - len(changed_recs),
        "expected_waiting_diff_min": run.expected_waiting_diff_min,
        "expected_travel_diff_min": run.expected_travel_diff_min,
        "estimated_fuel_impact_liters": run.estimated_fuel_impact_liters,
    }

    if len(changed_recs) == 0:
        return apply_reallocation_decision(
            db=db,
            run=run,
            decision="Approved",
            user=user,
            notes="Auto-approved (no reassignment needed; existing assignments remain optimal).",
            is_auto=True,
            comparison_details=comparison,
            notify=True,
        )

    if not has_invalid_current and not improves_grade_blend and not force_apply and proposed_total_cost >= current_total_cost - 1e-6:
        rejected = apply_reallocation_decision(
            db=db,
            run=run,
            decision="Rejected",
            user=user,
            notes=(
                f"Auto-rejected: proposed cost ({proposed_total_cost:.4f}) does not improve "
                f"current allocation cost ({current_total_cost:.4f}) after reassignment penalties."
            ),
            is_auto=True,
            comparison_details=comparison,
            notify=False,
        )
        ws_manager.send_to_roles_sync(
            ["administrator", "fleet_manager", "dispatcher", "viewer"],
            "reallocation_no_improvement",
            {"run_id": rejected.id, "comparison": comparison},
        )
        return rejected

    reason_summary = (
        "Auto-approved: resolves unavailable/infeasible assignment under safety constraints."
        if has_invalid_current
        else f"Auto-approved: improves objective J by {cost_improvement:.4f} (including reassignment penalties)."
    )
    return apply_reallocation_decision(
        db=db,
        run=run,
        decision="Approved",
        user=user,
        notes=reason_summary,
        is_auto=True,
        comparison_details=comparison,
        notify=True,
    )
