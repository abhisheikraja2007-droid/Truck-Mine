from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple
from sqlalchemy.orm import Session

from app.models.equipment import DumpSite, Excavator, Truck
from app.models.optimization import OptimizationParameters
from app.services.fuel_waiting import (
    estimate_cycle_fuel_liters,
    estimate_excavator_waiting_time_min,
    estimate_lookahead_waiting_time_min,
)
from app.services.routing_engine import RoadNetworkRouter, haversine_km

UNAVAILABLE_TRUCK_STATUSES = {"Under maintenance", "Breakdown", "Offline"}
UNAVAILABLE_EXCAVATOR_STATUSES = {"Under maintenance", "Breakdown", "Offline"}
FUEL_RESERVE_PCT = 10.0


@dataclass
class PairCostEvaluation:
    truck_id: int
    excavator_id: int
    feasible: bool
    infeasibility_reason: Optional[str]
    distance_km: float
    travel_time_min: float
    waiting_time_min: float
    fuel_liters: float
    congestion_penalty_min: float
    reassignment_penalty: float
    normalized_cost: float
    route_node_path: List[int]
    route_edge_path: List[int]


def evaluate_truck_excavator_pair(
    truck: Truck,
    excavator: Excavator,
    current_queue_count: int,
    params: OptimizationParameters,
    router: Optional[RoadNetworkRouter] = None,
    loaded_router: Optional[RoadNetworkRouter] = None,
    dump_sites: Optional[List[DumpSite]] = None,
    incoming_arrivals: Optional[List[Tuple[float, float]]] = None,
    use_lookahead: bool = True,
) -> PairCostEvaluation:
    if not truck.is_active or truck.status in UNAVAILABLE_TRUCK_STATUSES:
        return PairCostEvaluation(
            truck_id=truck.id,
            excavator_id=excavator.id,
            feasible=False,
            infeasibility_reason=f"Truck {truck.truck_code} is unavailable (status: {truck.status}).",
            distance_km=0.0,
            travel_time_min=0.0,
            waiting_time_min=0.0,
            fuel_liters=0.0,
            congestion_penalty_min=0.0,
            reassignment_penalty=0.0,
            normalized_cost=float("inf"),
            route_node_path=[],
            route_edge_path=[],
        )

    if not excavator.is_active or not excavator.is_available or excavator.status in UNAVAILABLE_EXCAVATOR_STATUSES:
        return PairCostEvaluation(
            truck_id=truck.id,
            excavator_id=excavator.id,
            feasible=False,
            infeasibility_reason=f"Excavator {excavator.excavator_code} is unavailable (status: {excavator.status}).",
            distance_km=0.0,
            travel_time_min=0.0,
            waiting_time_min=0.0,
            fuel_liters=0.0,
            congestion_penalty_min=0.0,
            reassignment_penalty=0.0,
            normalized_cost=float("inf"),
            route_node_path=[],
            route_edge_path=[],
        )

    if truck.payload_capacity_tonnes > excavator.loading_capacity_tonnes:
        return PairCostEvaluation(
            truck_id=truck.id,
            excavator_id=excavator.id,
            feasible=False,
            infeasibility_reason=(
                f"Capacity mismatch: Truck {truck.truck_code} ({truck.payload_capacity_tonnes}t) "
                f"exceeds Excavator {excavator.excavator_code} limit ({excavator.loading_capacity_tonnes}t)."
            ),
            distance_km=0.0,
            travel_time_min=0.0,
            waiting_time_min=0.0,
            fuel_liters=0.0,
            congestion_penalty_min=0.0,
            reassignment_penalty=0.0,
            normalized_cost=float("inf"),
            route_node_path=[],
            route_edge_path=[],
        )

    route_node_path: List[int] = []
    route_edge_path: List[int] = []
    congestion_penalty_min = 0.0
    empty_grade_fuel_mult = 1.0
    speed_factor = 40.0 / max(truck.max_speed_kmh, 10.0)

    if router and truck.current_node_id and excavator.node_id and len(router.nodes) > 0:
        route_res = router.find_shortest_path(truck.current_node_id, excavator.node_id)
        if not route_res["reachable"]:
            return PairCostEvaluation(
                truck_id=truck.id,
                excavator_id=excavator.id,
                feasible=False,
                infeasibility_reason=(
                    f"Road unreachable from node {truck.current_node_id} to {excavator.node_id}: "
                    f"{route_res['reason']}"
                ),
                distance_km=0.0,
                travel_time_min=0.0,
                waiting_time_min=0.0,
                fuel_liters=0.0,
                congestion_penalty_min=0.0,
                reassignment_penalty=0.0,
                normalized_cost=float("inf"),
                route_node_path=[],
                route_edge_path=[],
            )
        distance_km = route_res["total_distance_km"]
        travel_time_min = route_res["estimated_travel_min"] * speed_factor
        congestion_penalty_min = route_res["congestion_penalty_min"]
        empty_grade_fuel_mult = route_res.get("fuel_grade_multiplier", 1.0)
        route_node_path = route_res["node_path"]
        route_edge_path = route_res["edge_path"]
    else:
        distance_km = haversine_km(truck.latitude, truck.longitude, excavator.latitude, excavator.longitude)
        effective_speed_kmh = max(truck.max_speed_kmh * 0.8, 10.0)
        travel_time_min = (distance_km / effective_speed_kmh) * 60.0

    haul_to_dump_min = 0.0
    loaded_grade_fuel_mult = 1.0
    dump_wait_min = 0.0
    active_dumps = [d for d in (dump_sites or []) if d.is_active and d.capacity_tonnes_per_hour > 0]
    if active_dumps and excavator.node_id and loaded_router and len(loaded_router.nodes) > 0:
        preferred = [d for d in active_dumps if d.id == truck.assigned_dump_site_id]
        candidates = preferred if preferred else active_dumps
        best_dump_time = float("inf")
        best_dump_res = None
        best_dump_site = None
        for ds in candidates:
            if not ds.node_id:
                continue
            d_res = loaded_router.find_shortest_path(excavator.node_id, ds.node_id)
            if d_res["reachable"] and d_res["estimated_travel_min"] < best_dump_time:
                best_dump_time = d_res["estimated_travel_min"]
                best_dump_res = d_res
                best_dump_site = ds
        if best_dump_res and best_dump_site:
            haul_to_dump_min = best_dump_res["estimated_travel_min"] * speed_factor
            loaded_grade_fuel_mult = best_dump_res.get("fuel_grade_multiplier", 1.0)
            congestion_penalty_min += best_dump_res["congestion_penalty_min"] * 0.5
            exc_hourly_tonnes = excavator.loading_rate_tonnes_per_min * 60.0
            if exc_hourly_tonnes > best_dump_site.capacity_tonnes_per_hour:
                utilization_ratio = exc_hourly_tonnes / max(best_dump_site.capacity_tonnes_per_hour, 1.0)
                dump_wait_min = round((utilization_ratio - 1.0) * 3.0, 2)

    if use_lookahead and incoming_arrivals is not None:
        wait_info = estimate_lookahead_waiting_time_min(
            excavator=excavator,
            incoming_arrivals=incoming_arrivals,
            candidate_eta_min=travel_time_min,
            candidate_payload_tonnes=truck.payload_capacity_tonnes,
            horizon_min=30.0,
        )
    else:
        wait_info = estimate_excavator_waiting_time_min(
            excavator=excavator,
            current_queue_count=current_queue_count,
            avg_truck_payload_tonnes=truck.payload_capacity_tonnes,
        )
    waiting_time_min = wait_info["total_waiting_min"] + dump_wait_min
    loading_min = wait_info["loading_duration_min"]

    fuel_info = estimate_cycle_fuel_liters(
        truck=truck,
        travel_to_excavator_min=travel_time_min,
        waiting_min=waiting_time_min,
        loading_min=loading_min,
        haul_to_dump_min=haul_to_dump_min,
        empty_grade_fuel_multiplier=empty_grade_fuel_mult,
        loaded_grade_fuel_multiplier=loaded_grade_fuel_mult,
    )
    fuel_liters = fuel_info["total_estimated_liters"]

    if truck.estimated_fuel_level_pct is not None:
        tank_capacity_liters = max(300.0, truck.payload_capacity_tonnes * 5.0)
        usable_fuel_liters = tank_capacity_liters * max(0.0, (truck.estimated_fuel_level_pct - FUEL_RESERVE_PCT) / 100.0)
        if usable_fuel_liters < fuel_liters:
            return PairCostEvaluation(
                truck_id=truck.id,
                excavator_id=excavator.id,
                feasible=False,
                infeasibility_reason=(
                    f"Insufficient fuel range: Truck {truck.truck_code} has ~{usable_fuel_liters:.1f} L usable "
                    f"above {FUEL_RESERVE_PCT:.0f}% reserve, but haul cycle requires {fuel_liters:.1f} L."
                ),
                distance_km=round(distance_km, 4),
                travel_time_min=round(travel_time_min, 3),
                waiting_time_min=round(waiting_time_min, 3),
                fuel_liters=round(fuel_liters, 3),
                congestion_penalty_min=round(congestion_penalty_min, 3),
                reassignment_penalty=0.0,
                normalized_cost=float("inf"),
                route_node_path=[],
                route_edge_path=[],
            )

    reassignment_penalty = (
        1.0
        if (truck.assigned_excavator_id is not None and truck.assigned_excavator_id != excavator.id)
        else 0.0
    )

    return PairCostEvaluation(
        truck_id=truck.id,
        excavator_id=excavator.id,
        feasible=True,
        infeasibility_reason=None,
        distance_km=round(distance_km, 4),
        travel_time_min=round(travel_time_min + haul_to_dump_min * 0.5, 3),
        waiting_time_min=round(waiting_time_min, 3),
        fuel_liters=round(fuel_liters, 3),
        congestion_penalty_min=round(congestion_penalty_min, 3),
        reassignment_penalty=reassignment_penalty,
        normalized_cost=0.0,
        route_node_path=route_node_path,
        route_edge_path=route_edge_path,
    )


def compute_cost_matrix(
    trucks: List[Truck],
    excavators: List[Excavator],
    params: OptimizationParameters,
    db: Session,
    base_queue_counts: Optional[Dict[int, int]] = None,
    projected_edge_flows: Optional[Dict[int, int]] = None,
    use_lookahead: bool = True,
) -> Tuple[Dict[Tuple[int, int], PairCostEvaluation], List[str]]:
    router = RoadNetworkRouter(db, loaded=False, projected_edge_flows=projected_edge_flows)
    loaded_router = RoadNetworkRouter(db, loaded=True, projected_edge_flows=projected_edge_flows)
    dump_sites = db.query(DumpSite).filter(DumpSite.is_active == True).all()
    exc_map = {e.id: e for e in excavators}
    queue_counts = base_queue_counts or {
        exc.id: len([t for t in trucks if t.assigned_excavator_id == exc.id and t.status not in UNAVAILABLE_TRUCK_STATUSES])
        for exc in excavators
    }

    excavator_arrivals_by_exc: Dict[int, List[Tuple[int, float, float]]] = {exc.id: [] for exc in excavators}
    if use_lookahead:
        for t in trucks:
            if not t.is_active or t.status in UNAVAILABLE_TRUCK_STATUSES or not t.assigned_excavator_id:
                continue
            target_exc = exc_map.get(t.assigned_excavator_id)
            if not target_exc:
                continue
            if t.current_node_id and target_exc.node_id and len(router.nodes) > 0:
                r = router.find_shortest_path(t.current_node_id, target_exc.node_id)
                if r["reachable"]:
                    spd_factor = 40.0 / max(t.max_speed_kmh, 10.0)
                    eta = r["estimated_travel_min"] * spd_factor
                else:
                    eta = 0.0
            else:
                dist = haversine_km(t.latitude, t.longitude, target_exc.latitude, target_exc.longitude)
                eta = (dist / max(t.max_speed_kmh * 0.8, 10.0)) * 60.0
            if t.status == "Loading":
                eta = 0.0
            excavator_arrivals_by_exc[target_exc.id].append((t.id, eta, t.payload_capacity_tonnes))

    evaluations: Dict[Tuple[int, int], PairCostEvaluation] = {}
    feasible_evals: List[PairCostEvaluation] = []
    infeasibility_notes: List[str] = []

    for truck in trucks:
        truck_has_feasible = False
        for exc in excavators:
            peer_arrivals = (
                [(eta, payload) for tid, eta, payload in excavator_arrivals_by_exc[exc.id] if tid != truck.id]
                if use_lookahead
                else None
            )
            ev = evaluate_truck_excavator_pair(
                truck=truck,
                excavator=exc,
                current_queue_count=queue_counts.get(exc.id, 0),
                params=params,
                router=router,
                loaded_router=loaded_router,
                dump_sites=dump_sites,
                incoming_arrivals=peer_arrivals,
                use_lookahead=use_lookahead,
            )
            evaluations[(truck.id, exc.id)] = ev
            if ev.feasible:
                feasible_evals.append(ev)
                truck_has_feasible = True
        if not truck_has_feasible and truck.is_active and truck.status not in UNAVAILABLE_TRUCK_STATUSES:
            reasons = [evaluations[(truck.id, e.id)].infeasibility_reason for e in excavators if evaluations[(truck.id, e.id)].infeasibility_reason]
            infeasibility_notes.append(f"Truck {truck.truck_code} has no feasible excavator: {'; '.join(reasons[:3])}")

    if not feasible_evals:
        return evaluations, infeasibility_notes

    # Normalize each term by its max (or 1.0 if 0) so units (min, L, binary) are comparable
    max_t = max((e.travel_time_min for e in feasible_evals), default=1.0) or 1.0
    max_q = max((e.waiting_time_min for e in feasible_evals), default=1.0) or 1.0
    max_f = max((e.fuel_liters for e in feasible_evals), default=1.0) or 1.0
    max_c = max((e.congestion_penalty_min for e in feasible_evals), default=1.0) or 1.0

    for ev in feasible_evals:
        norm_t = ev.travel_time_min / max_t
        norm_q = ev.waiting_time_min / max_q
        norm_f = ev.fuel_liters / max_f
        norm_r = ev.reassignment_penalty  # already in [0, 1]
        norm_c = ev.congestion_penalty_min / max_c

        j_cost = (
            params.alpha_travel_time * norm_t
            + params.beta_waiting_time * norm_q
            + params.gamma_fuel * norm_f
            + params.lambda_reassignment * norm_r
            + params.mu_congestion * norm_c
        )
        ev.normalized_cost = round(j_cost, 6)

    return evaluations, infeasibility_notes
