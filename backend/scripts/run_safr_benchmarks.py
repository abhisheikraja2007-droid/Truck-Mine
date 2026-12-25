import json
import math
import random
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.database import Base
from app.models.equipment import DumpSite, Excavator, Truck
from app.models.optimization import OptimizationParameters, OptimizationRecommendation
from app.models.road_network import RoadEdge, RoadNode
from app.services.cost_engine import UNAVAILABLE_TRUCK_STATUSES, compute_cost_matrix
from app.services.optimizer import (
    project_edge_flows,
    solve_coupled_cp_sat_allocation,
    solve_cp_sat_allocation,
    solve_min_cost_flow_allocation,
)
from app.services.routing_engine import BPR_ALPHA, BPR_BETA, edge_capacity_trucks
from app.services.safr_engine import run_safr_reoptimization


def create_memory_session():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=engine)
    return sessionmaker(autocommit=False, autoflush=False, bind=engine)()


def build_mine_world(db, num_trucks: int, num_excavators: int, seed: int = 42):
    rng = random.Random(seed)
    base_lat, base_lon = -23.5500, 119.7500

    yard = RoadNode(
        node_code="N-YARD",
        name="Main Dispatch Yard",
        node_type="yard",
        latitude=base_lat,
        longitude=base_lon,
        elevation_m=0.0,
        is_intersection=False,
        data_origin="demonstration",
    )
    db.add(yard)
    db.flush()

    num_ints = max(4, num_excavators)
    intersections = []
    for i in range(num_ints):
        angle = (2.0 * math.pi * i) / num_ints
        radius = 0.012 + (i % 3) * 0.004
        nd = RoadNode(
            node_code=f"N-INT{i+1}",
            name=f"Haul Intersection {i+1}",
            node_type="intersection",
            latitude=base_lat + radius * math.cos(angle),
            longitude=base_lon + radius * math.sin(angle),
            elevation_m=-30.0 - (i % 3) * 20.0,
            is_intersection=True,
            data_origin="demonstration",
        )
        db.add(nd)
        intersections.append(nd)
    db.flush()

    dump_sites = []
    for d in range(2):
        dn = RoadNode(
            node_code=f"N-DUMP{d+1}",
            name=f"Primary Crusher {d+1}" if d == 0 else f"Waste Dump {d+1}",
            node_type="dump_site",
            latitude=base_lat + 0.020 * (1 if d == 0 else -1),
            longitude=base_lon + 0.018 * (1 if d == 0 else -1),
            elevation_m=15.0 + d * 10.0,
            is_intersection=False,
            data_origin="demonstration",
        )
        db.add(dn)
        db.flush()
        ds = DumpSite(
            site_code=f"DMP-0{d+1}",
            name=dn.name,
            material_type="Ore" if d == 0 else "Waste",
            latitude=dn.latitude,
            longitude=dn.longitude,
            node_id=dn.id,
            capacity_tonnes_per_hour=2400.0 if d == 0 else 3000.0,
            is_active=True,
            data_origin="demonstration",
        )
        db.add(ds)
        dump_sites.append((ds, dn))
    db.flush()

    excavators = []
    exc_nodes = []
    for e in range(num_excavators):
        angle = (2.0 * math.pi * e) / num_excavators + 0.25
        radius = 0.024 + (e % 2) * 0.006
        en = RoadNode(
            node_code=f"N-EX{e+1:02d}",
            name=f"Bench {e+1} Loading Face",
            node_type="excavator",
            latitude=base_lat + radius * math.cos(angle),
            longitude=base_lon + radius * math.sin(angle),
            elevation_m=-90.0 - (e % 3) * 25.0,
            is_intersection=False,
            data_origin="demonstration",
        )
        db.add(en)
        db.flush()
        exc_nodes.append(en)
        max_q = max(5, math.ceil((num_trucks / max(num_excavators - 1, 1)) * 1.35))
        exc = Excavator(
            excavator_code=f"EX-{e+1:02d}",
            name=f"Hydraulic Shovel {e+1}",
            loading_capacity_tonnes=240.0,
            loading_rate_tonnes_per_min=32.0 + (e % 3) * 5.0,
            latitude=en.latitude,
            longitude=en.longitude,
            location_name=en.name,
            node_id=en.id,
            status="Operational",
            is_available=True,
            is_active=True,
            max_queue_capacity=max_q,
            data_origin="demonstration",
        )
        db.add(exc)
        excavators.append(exc)
    db.flush()

    edges = []
    seen_pairs = set()
    edge_idx = 1

    def add_edge(n1, n2, dist_km, cong=0.12):
        nonlocal edge_idx
        key = (n1.id, n2.id)
        if key in seen_pairs or (n2.id, n1.id) in seen_pairs or n1.id == n2.id:
            return
        seen_pairs.add(key)
        ed = RoadEdge(
            edge_code=f"E-{edge_idx:03d}",
            name=f"{n1.node_code} to {n2.node_code}",
            from_node_id=n1.id,
            to_node_id=n2.id,
            distance_km=round(dist_km, 2),
            max_speed_kmh=45.0,
            current_speed_kmh=40.0,
            road_condition="Good",
            condition_factor=1.0,
            congestion_level=round(cong, 2),
            is_available=True,
            is_restricted=False,
            is_bidirectional=True,
            data_origin="demonstration",
        )
        db.add(ed)
        edges.append(ed)
        edge_idx += 1

    for i, nd in enumerate(intersections):
        add_edge(yard, nd, 1.1 + rng.uniform(0.0, 0.5), rng.uniform(0.05, 0.22))
        nxt = intersections[(i + 1) % len(intersections)]
        add_edge(nd, nxt, 1.0 + rng.uniform(0.0, 0.6), rng.uniform(0.08, 0.28))

    for e_i, en in enumerate(exc_nodes):
        primary_int = intersections[e_i % len(intersections)]
        secondary_int = intersections[(e_i + 1) % len(intersections)]
        add_edge(primary_int, en, 1.3 + rng.uniform(0.0, 0.7), rng.uniform(0.05, 0.25))
        add_edge(secondary_int, en, 1.8 + rng.uniform(0.0, 0.8), rng.uniform(0.10, 0.30))

    for d_i, (_, dn) in enumerate(dump_sites):
        for k in range(min(3, len(intersections))):
            target_int = intersections[(d_i * 2 + k) % len(intersections)]
            add_edge(target_int, dn, 1.5 + rng.uniform(0.0, 0.6), rng.uniform(0.08, 0.20))

    db.flush()

    all_start_nodes = [yard] + intersections + exc_nodes
    trucks = []
    for t in range(num_trucks):
        start_nd = all_start_nodes[t % len(all_start_nodes)]
        tr = Truck(
            truck_code=f"TRK-{101+t}",
            name=f"Haul Truck {101+t}",
            payload_capacity_tonnes=100.0 if t % 3 != 0 else 150.0,
            max_speed_kmh=42.0 + (t % 4) * 2.0,
            current_speed_kmh=25.0,
            latitude=start_nd.latitude,
            longitude=start_nd.longitude,
            current_location=start_nd.name,
            current_node_id=start_nd.id,
            assigned_dump_site_id=dump_sites[t % len(dump_sites)][0].id,
            status="Available",
            fuel_consumption_rate_lph=48.0,
            fuel_rate_loaded_lph=68.0,
            fuel_rate_empty_lph=36.0,
            fuel_rate_idle_lph=12.0,
            estimated_fuel_level_pct=78.0 - (t % 5) * 6.0,
            is_active=True,
            data_origin="demonstration",
        )
        db.add(tr)
        trucks.append(tr)
    db.flush()

    params = OptimizationParameters(
        version=1,
        name="Benchmark Params",
        alpha_travel_time=0.25,
        beta_waiting_time=0.25,
        gamma_fuel=0.15,
        lambda_reassignment=0.20,
        mu_congestion=0.15,
        max_acceptable_waiting_min=20.0,
        optimization_timeout_sec=15,
        reallocation_expansion_limit=5,
        congestion_threshold=0.75,
        event_cooldown_sec=30,
        stale_gps_threshold_sec=120,
        is_active=True,
        is_default_baseline=True,
    )
    db.add(params)
    db.commit()

    evals, _ = compute_cost_matrix(trucks, excavators, params, db)
    init = solve_min_cost_flow_allocation(trucks, excavators, evals)
    for tid, eid in init["assignments"].items():
        tr = next(x for x in trucks if x.id == tid)
        tr.assigned_excavator_id = eid
        tr.status = "Assigned"
        ev = evals[(tid, eid)]
        tr.current_route_json = json.dumps({"node_path": ev.route_node_path, "edge_path": ev.route_edge_path})
    db.commit()
    return trucks, excavators, edges, params


def metrics_for_assignments(assignments, prev_map, evals):
    if not assignments:
        return {"churn_pct": 0.0, "changed": 0, "avg_wait": 0.0, "avg_travel": 0.0, "total_fuel": 0.0, "op_cost": 0.0}
    changed = sum(1 for tid, eid in assignments.items() if prev_map.get(tid) is not None and prev_map.get(tid) != eid)
    churn_pct = (changed / len(assignments)) * 100.0
    waits = [evals[(t, e)].waiting_time_min for t, e in assignments.items() if (t, e) in evals]
    travels = [evals[(t, e)].travel_time_min for t, e in assignments.items() if (t, e) in evals]
    fuels = [evals[(t, e)].fuel_liters for t, e in assignments.items() if (t, e) in evals]
    costs = [evals[(t, e)].normalized_cost for t, e in assignments.items() if (t, e) in evals]
    return {
        "churn_pct": round(churn_pct, 2),
        "changed": changed,
        "avg_wait": round(statistics.mean(waits), 2) if waits else 0.0,
        "avg_travel": round(statistics.mean(travels), 2) if travels else 0.0,
        "total_fuel": round(sum(fuels), 2),
        "op_cost": round(sum(costs), 4),
    }


def run_experiment_1_safr_vs_baseline():
    scenarios = (
        [("excavator_breakdown", i) for i in range(5)]
        + [("truck_breakdown", i * 4) for i in range(4)]
        + [("road_closure", i + 6) for i in range(5)]
        + [("major_congestion", i + 1) for i in range(4)]
    )
    rows = []
    for idx, (stype, target_idx) in enumerate(scenarios):
        db = create_memory_session()
        trucks, excavators, edges, params = build_mine_world(db, num_trucks=20, num_excavators=5, seed=100 + idx)
        prev_map = {t.id: t.assigned_excavator_id for t in trucks}

        disr_excs, disr_trucks, blocked_edges = [], [], []
        if stype == "excavator_breakdown":
            ex = excavators[target_idx % len(excavators)]
            ex.status = "Breakdown"
            ex.is_available = False
            disr_excs = [ex.id]
        elif stype == "truck_breakdown":
            tr = trucks[target_idx % len(trucks)]
            tr.status = "Breakdown"
            disr_trucks = [tr.id]
        elif stype == "road_closure":
            ed = edges[target_idx % len(edges)]
            ed.is_available = False
            blocked_edges = [ed.id]
        elif stype == "major_congestion":
            ed = edges[target_idx % len(edges)]
            ed.congestion_level = 0.90
            ed.current_speed_kmh = 12.0
            blocked_edges = [ed.id]
        db.commit()

        # Baseline full re-optimization (lambda = 0, no fixed assignments)
        base_params = OptimizationParameters(
            version=99,
            name="Baseline",
            alpha_travel_time=0.3125,
            beta_waiting_time=0.3125,
            gamma_fuel=0.1875,
            lambda_reassignment=0.0,
            mu_congestion=0.1875,
            max_acceptable_waiting_min=params.max_acceptable_waiting_min,
            optimization_timeout_sec=15,
        )
        t0 = time.perf_counter()
        base_evals, _ = compute_cost_matrix(trucks, excavators, base_params, db)
        base_res = solve_cp_sat_allocation(trucks, excavators, base_evals, fixed_assignments=None, timeout_sec=15)
        base_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        base_m = metrics_for_assignments(base_res["assignments"], prev_map, base_evals)

        # SAFR reoptimization
        safr_run = run_safr_reoptimization(
            db=db,
            params=params,
            triggered_by_user="benchmark",
            disrupted_truck_ids=disr_trucks,
            disrupted_excavator_ids=disr_excs,
            blocked_edge_ids=blocked_edges,
        )
        safr_recs = db.query(OptimizationRecommendation).filter(OptimizationRecommendation.optimization_run_id == safr_run.id).all()
        safr_assign = {r.truck_id: r.recommended_excavator_id for r in safr_recs}
        safr_m = metrics_for_assignments(safr_assign, prev_map, base_evals)

        rows.append({
            "scenario": f"{stype}_{idx+1}",
            "category": stype,
            "base_churn_pct": base_m["churn_pct"],
            "safr_churn_pct": safr_m["churn_pct"],
            "base_wait_min": base_m["avg_wait"],
            "safr_wait_min": safr_m["avg_wait"],
            "base_fuel_l": base_m["total_fuel"],
            "safr_fuel_l": safr_m["total_fuel"],
            "base_ms": base_ms,
            "safr_ms": safr_run.execution_duration_ms,
            "expanded": safr_run.expanded_to_full_fleet,
        })
        db.close()

    by_cat = {}
    for cat in ["excavator_breakdown", "truck_breakdown", "road_closure", "major_congestion"]:
        sub = [r for r in rows if r["category"] == cat]
        by_cat[cat] = {
            "count": len(sub),
            "base_churn_pct": round(statistics.mean(r["base_churn_pct"] for r in sub), 2),
            "safr_churn_pct": round(statistics.mean(r["safr_churn_pct"] for r in sub), 2),
            "wait_delta_min": round(statistics.mean(r["safr_wait_min"] - r["base_wait_min"] for r in sub), 2),
            "fuel_delta_pct": round(
                statistics.mean(((r["safr_fuel_l"] - r["base_fuel_l"]) / max(r["base_fuel_l"], 1.0)) * 100.0 for r in sub),
                2,
            ),
            "base_ms": round(statistics.mean(r["base_ms"] for r in sub), 2),
            "safr_ms": round(statistics.mean(r["safr_ms"] for r in sub), 2),
        }

    overall = {
        "scenarios": len(rows),
        "base_churn_pct": round(statistics.mean(r["base_churn_pct"] for r in rows), 2),
        "safr_churn_pct": round(statistics.mean(r["safr_churn_pct"] for r in rows), 2),
        "churn_reduction_pct": round(
            (1.0 - statistics.mean(r["safr_churn_pct"] for r in rows) / max(statistics.mean(r["base_churn_pct"] for r in rows), 0.01)) * 100.0,
            1,
        ),
        "wait_delta_min": round(statistics.mean(r["safr_wait_min"] - r["base_wait_min"] for r in rows), 2),
        "fuel_delta_pct": round(
            statistics.mean(((r["safr_fuel_l"] - r["base_fuel_l"]) / max(r["base_fuel_l"], 1.0)) * 100.0 for r in rows),
            2,
        ),
        "base_ms": round(statistics.mean(r["base_ms"] for r in rows), 2),
        "safr_ms": round(statistics.mean(r["safr_ms"] for r in rows), 2),
        "expansion_rate_pct": round((sum(1 for r in rows if r["expanded"]) / len(rows)) * 100.0, 1),
    }
    return {"overall": overall, "by_category": by_cat}


def run_experiment_2_lambda_pareto():
    lambdas = [0.00, 0.05, 0.10, 0.15, 0.20, 0.30, 0.40, 0.50]
    pareto = []
    for lam in lambdas:
        rem = 1.0 - lam
        churns, waits, travels, fuels = [], [], [], []
        for s in range(6):
            db = create_memory_session()
            trucks, excavators, edges, _ = build_mine_world(db, num_trucks=20, num_excavators=5, seed=200 + s)
            prev_map = {t.id: t.assigned_excavator_id for t in trucks}
            # Disrupt one excavator and spike congestion on one road
            excavators[s % 5].status = "Breakdown"
            excavators[s % 5].is_available = False
            edges[(s + 2) % len(edges)].congestion_level = 0.85
            db.commit()

            p = OptimizationParameters(
                version=1,
                name=f"lambda_{lam}",
                alpha_travel_time=round(rem * 0.3125, 4),
                beta_waiting_time=round(rem * 0.3125, 4),
                gamma_fuel=round(rem * 0.1875, 4),
                lambda_reassignment=lam,
                mu_congestion=round(rem * 0.1875, 4),
                max_acceptable_waiting_min=20.0,
                optimization_timeout_sec=15,
            )
            evals, _ = compute_cost_matrix(trucks, excavators, p, db)
            res = solve_cp_sat_allocation(trucks, excavators, evals, fixed_assignments=None, timeout_sec=15)
            m = metrics_for_assignments(res["assignments"], prev_map, evals)
            churns.append(m["churn_pct"])
            waits.append(m["avg_wait"])
            travels.append(m["avg_travel"])
            fuels.append(m["total_fuel"])
            db.close()

        pareto.append({
            "lambda": lam,
            "churn_pct": round(statistics.mean(churns), 2),
            "avg_wait_min": round(statistics.mean(waits), 2),
            "avg_travel_min": round(statistics.mean(travels), 2),
            "total_fuel_l": round(statistics.mean(fuels), 2),
        })
    return pareto


def run_experiment_3_scale_stress():
    configs = [
        (10, 3),
        (50, 12),
        (100, 22),
        (200, 40),
    ]
    scale_rows = []
    for n_trucks, n_excs in configs:
        db = create_memory_session()
        trucks, excavators, edges, params = build_mine_world(db, num_trucks=n_trucks, num_excavators=n_excs, seed=300 + n_trucks)
        params.max_acceptable_waiting_min = 35.0
        db.commit()

        t0 = time.perf_counter()
        evals, _ = compute_cost_matrix(trucks, excavators, params, db)
        matrix_ms = round((time.perf_counter() - t0) * 1000.0, 2)

        mcf = solve_min_cost_flow_allocation(trucks, excavators, evals)
        cp_full = solve_cp_sat_allocation(trucks, excavators, evals, timeout_sec=15)

        # Trigger excavator breakdown for SAFR timing
        excavators[0].status = "Breakdown"
        excavators[0].is_available = False
        db.commit()

        safr_restricted = run_safr_reoptimization(
            db=db,
            params=params,
            triggered_by_user="scale_test",
            disrupted_excavator_ids=[excavators[0].id],
            force_expand=False,
        )
        safr_expanded = run_safr_reoptimization(
            db=db,
            params=params,
            triggered_by_user="scale_test",
            disrupted_excavator_ids=[excavators[0].id],
            force_expand=True,
        )
        scale_rows.append({
            "trucks": n_trucks,
            "excavators": n_excs,
            "cost_matrix_ms": matrix_ms,
            "mcf_ms": mcf["duration_ms"],
            "cp_sat_full_ms": cp_full["duration_ms"],
            "safr_restricted_ms": safr_restricted.execution_duration_ms,
            "safr_expanded_ms": safr_expanded.execution_duration_ms,
            "safr_changed": safr_restricted.assignments_changed_count,
            "safr_preserved": len(safr_restricted.preserved_truck_ids or []),
            "status": safr_restricted.status,
        })
        db.close()
    return scale_rows


def run_experiment_4_compound_disruptions():
    def run_cascade(mode: str):
        db = create_memory_session()
        trucks, excavators, edges, params = build_mine_world(db, num_trucks=20, num_excavators=5, seed=404)
        base_params = OptimizationParameters(
            version=99,
            name="Baseline",
            alpha_travel_time=0.3125,
            beta_waiting_time=0.3125,
            gamma_fuel=0.1875,
            lambda_reassignment=0.0,
            mu_congestion=0.1875,
            max_acceptable_waiting_min=20.0,
            optimization_timeout_sec=15,
        )
        stages = []
        cum_changes = 0

        events = [
            ("t=0m: EX-01 Breakdown", lambda: setattr(excavators[0], "is_available", False) or setattr(excavators[0], "status", "Breakdown"), {"exc": [excavators[0].id]}),
            ("t+2m: Haul Road Closure", lambda: setattr(edges[7], "is_available", False), {"edge": [edges[7].id]}),
            ("t+4m: TRK-104 Breakdown + Congestion", lambda: (setattr(trucks[3], "status", "Breakdown"), setattr(edges[2], "congestion_level", 0.90)), {"truck": [trucks[3].id], "edge": [edges[2].id]}),
        ]

        for label, mutate, info in events:
            prev_map = {t.id: t.assigned_excavator_id for t in trucks}
            mutate()
            db.commit()

            if mode == "safr":
                run = run_safr_reoptimization(
                    db=db,
                    params=params,
                    triggered_by_user="cascade_test",
                    disrupted_excavator_ids=info.get("exc"),
                    disrupted_truck_ids=info.get("truck"),
                    blocked_edge_ids=info.get("edge"),
                )
                safr_recs = db.query(OptimizationRecommendation).filter(OptimizationRecommendation.optimization_run_id == run.id).all()
                new_assign = {r.truck_id: r.recommended_excavator_id for r in safr_recs}
                expanded = run.expanded_to_full_fleet
                dur_ms = run.execution_duration_ms
            else:
                t0 = time.perf_counter()
                evals, _ = compute_cost_matrix(trucks, excavators, base_params, db)
                res = solve_cp_sat_allocation(trucks, excavators, evals, timeout_sec=15)
                new_assign = res["assignments"]
                expanded = True
                dur_ms = round((time.perf_counter() - t0) * 1000.0, 2)

            changed = sum(1 for tid, eid in new_assign.items() if prev_map.get(tid) is not None and prev_map.get(tid) != eid)
            cum_changes += changed
            for tid, eid in new_assign.items():
                tr = next(x for x in trucks if x.id == tid)
                if tr.status not in UNAVAILABLE_TRUCK_STATUSES:
                    tr.assigned_excavator_id = eid
            db.commit()
            stages.append({
                "stage": label,
                "changed": changed,
                "cumulative_changes": cum_changes,
                "expanded": expanded,
                "duration_ms": dur_ms,
            })

        db.close()
        return {"mode": mode, "total_reassignments": cum_changes, "stages": stages}

    return {
        "safr": run_cascade("safr"),
        "baseline": run_cascade("baseline"),
    }


def run_experiment_5_coupled_vs_decoupled():
    db = create_memory_session()
    yard = RoadNode(node_code="N-Y", name="Yard", node_type="yard", latitude=-23.50, longitude=119.70, elevation_m=0.0, data_origin="demonstration")
    ramp_mid = RoadNode(node_code="N-RM", name="Narrow Ramp Mid", node_type="intersection", latitude=-23.506, longitude=119.704, elevation_m=-60.0, is_intersection=True, data_origin="demonstration")
    wide_mid = RoadNode(node_code="N-WM", name="Wide Haul Bypass", node_type="intersection", latitude=-23.508, longitude=119.712, elevation_m=-45.0, is_intersection=True, data_origin="demonstration")
    n_ex1 = RoadNode(node_code="N-E1", name="Bench 1", node_type="excavator", latitude=-23.512, longitude=119.705, elevation_m=-90.0, data_origin="demonstration")
    n_ex2 = RoadNode(node_code="N-E2", name="Bench 2", node_type="excavator", latitude=-23.514, longitude=119.714, elevation_m=-80.0, data_origin="demonstration")
    db.add_all([yard, ramp_mid, wide_mid, n_ex1, n_ex2])
    db.flush()

    e_narrow = RoadEdge(edge_code="E-NARROW", name="Narrow Pit Ramp", from_node_id=yard.id, to_node_id=ramp_mid.id, distance_km=1.0, max_speed_kmh=38.0, current_speed_kmh=38.0, congestion_level=0.05, is_available=True, is_bidirectional=True, data_origin="demonstration")
    e_narrow_ex1 = RoadEdge(edge_code="E-N-E1", name="Ramp to EX1", from_node_id=ramp_mid.id, to_node_id=n_ex1.id, distance_km=0.6, max_speed_kmh=38.0, current_speed_kmh=38.0, congestion_level=0.05, is_available=True, is_bidirectional=True, data_origin="demonstration")
    e_wide = RoadEdge(edge_code="E-WIDE", name="Wide Main Haul", from_node_id=yard.id, to_node_id=wide_mid.id, distance_km=1.35, max_speed_kmh=45.0, current_speed_kmh=44.0, congestion_level=0.05, is_available=True, is_bidirectional=True, data_origin="demonstration")
    e_wide_ex2 = RoadEdge(edge_code="E-W-E2", name="Wide to EX2", from_node_id=wide_mid.id, to_node_id=n_ex2.id, distance_km=0.85, max_speed_kmh=45.0, current_speed_kmh=44.0, congestion_level=0.05, is_available=True, is_bidirectional=True, data_origin="demonstration")
    e_cross = RoadEdge(edge_code="E-CROSS", name="Wide to EX1 Link", from_node_id=wide_mid.id, to_node_id=n_ex1.id, distance_km=1.1, max_speed_kmh=45.0, current_speed_kmh=42.0, congestion_level=0.05, is_available=True, is_bidirectional=True, data_origin="demonstration")
    db.add_all([e_narrow, e_narrow_ex1, e_wide, e_wide_ex2, e_cross])
    db.flush()

    ex1 = Excavator(excavator_code="EX-01", name="Narrow Bench Shovel", loading_capacity_tonnes=240.0, loading_rate_tonnes_per_min=45.0, latitude=n_ex1.latitude, longitude=n_ex1.longitude, location_name="Bench 1", node_id=n_ex1.id, status="Operational", is_available=True, is_active=True, max_queue_capacity=8, data_origin="demonstration")
    ex2 = Excavator(excavator_code="EX-02", name="Wide Bypass Shovel", loading_capacity_tonnes=240.0, loading_rate_tonnes_per_min=45.0, latitude=n_ex2.latitude, longitude=n_ex2.longitude, location_name="Bench 2", node_id=n_ex2.id, status="Operational", is_available=True, is_active=True, max_queue_capacity=8, data_origin="demonstration")
    db.add_all([ex1, ex2])
    db.flush()

    trucks = []
    for i in range(10):
        tr = Truck(truck_code=f"TRK-{201+i}", name=f"Truck {201+i}", payload_capacity_tonnes=100.0, max_speed_kmh=42.0, current_speed_kmh=25.0, latitude=yard.latitude, longitude=yard.longitude, current_location="Yard", current_node_id=yard.id, status="Available", is_active=True, data_origin="demonstration")
        db.add(tr)
        trucks.append(tr)

    params = OptimizationParameters(version=1, name="Coupled Test", alpha_travel_time=0.45, beta_waiting_time=0.10, gamma_fuel=0.10, lambda_reassignment=0.05, mu_congestion=0.30, max_acceptable_waiting_min=20.0, optimization_timeout_sec=15, is_active=True)
    db.add(params)
    db.commit()

    decoupled_res, dec_evals = solve_coupled_cp_sat_allocation(db, trucks, [ex1, ex2], params, max_iters=1, enable_grade_blending=False)
    coupled_res, coup_evals = solve_coupled_cp_sat_allocation(db, trucks, [ex1, ex2], params, max_iters=3, enable_grade_blending=False)

    dec_narrow_flow = decoupled_res["projected_edge_flows"].get(e_narrow.id, 0)
    coup_narrow_flow = coupled_res["projected_edge_flows"].get(e_narrow.id, 0)
    cap_narrow = edge_capacity_trucks(e_narrow)
    dec_bpr_mult = round(1.0 + BPR_ALPHA * ((dec_narrow_flow / cap_narrow) ** BPR_BETA), 2)
    coup_bpr_mult = round(1.0 + BPR_ALPHA * ((coup_narrow_flow / cap_narrow) ** BPR_BETA), 2)
    db.close()

    return {
        "decoupled_narrow_ramp_trucks": dec_narrow_flow,
        "coupled_narrow_ramp_trucks": coup_narrow_flow,
        "decoupled_peak_saturation": decoupled_res["peak_edge_saturation"],
        "coupled_peak_saturation": coupled_res["peak_edge_saturation"],
        "decoupled_bpr_travel_multiplier": dec_bpr_mult,
        "coupled_bpr_travel_multiplier": coup_bpr_mult,
        "coupled_iterations": coupled_res["coupled_iterations"],
    }


def run_experiment_6_lookahead_vs_myopic():
    db = create_memory_session()
    trucks, excavators, edges, params = build_mine_world(db, num_trucks=15, num_excavators=3, seed=606)
    # Create an anti-myopic trap: EX-01 has 0 trucks currently loading, 5 en-route arriving in 2-4 min;
    # EX-02 has 2 trucks far away; EX-03 has 2 trucks staggered. 6 newly available trucks need dispatch.
    for idx, tr in enumerate(trucks):
        if idx < 5:
            tr.assigned_excavator_id = excavators[0].id
            tr.status = "Traveling to excavator"
            tr.current_node_id = excavators[0].node_id
        elif idx < 7:
            tr.assigned_excavator_id = excavators[1].id
            tr.status = "Traveling to excavator"
        elif idx < 9:
            tr.assigned_excavator_id = excavators[2].id
            tr.status = "Traveling to excavator"
        else:
            tr.assigned_excavator_id = None
            tr.status = "Available"
    db.commit()

    def replay_30min_wait(assignments, evals):
        by_exc = {e.id: [] for e in excavators}
        for tid, eid in assignments.items():
            ev = evals.get((tid, eid))
            tr = next(t for t in trucks if t.id == tid)
            if ev and ev.feasible:
                by_exc[eid].append((ev.travel_time_min, tr.payload_capacity_tonnes))
        waits = []
        for exc in excavators:
            rate = max(exc.loading_rate_tonnes_per_min, 1.0)
            finish = 0.0
            for arr, payload in sorted(by_exc[exc.id], key=lambda x: x[0]):
                if arr > 30.0:
                    continue
                wait = max(0.0, finish - arr)
                waits.append(wait)
                finish = max(finish, arr) + (payload / rate)
        return round(statistics.mean(waits), 2) if waits else 0.0, round(max(waits), 2) if waits else 0.0

    # Myopic baseline only sees trucks physically waiting/loading at the shovel right now (0 at EX-01!),
    # ignoring the 5 trucks already en route to EX-01.
    myopic_queue_counts = {
        exc.id: len([t for t in trucks if t.assigned_excavator_id == exc.id and t.status in ("Loading", "Idle")])
        for exc in excavators
    }
    myopic_evals, _ = compute_cost_matrix(trucks, excavators, params, db, base_queue_counts=myopic_queue_counts, use_lookahead=False)
    myopic_res = solve_cp_sat_allocation(trucks, excavators, myopic_evals, enable_grade_blending=False)
    myopic_avg_w, myopic_max_w = replay_30min_wait(myopic_res["assignments"], myopic_evals)

    look_evals, _ = compute_cost_matrix(trucks, excavators, params, db, use_lookahead=True)
    look_res = solve_cp_sat_allocation(trucks, excavators, look_evals, enable_grade_blending=False)
    look_avg_w, look_max_w = replay_30min_wait(look_res["assignments"], look_evals)
    db.close()

    return {
        "myopic_avg_wait_min": myopic_avg_w,
        "lookahead_avg_wait_min": look_avg_w,
        "myopic_peak_wait_min": myopic_max_w,
        "lookahead_peak_wait_min": look_max_w,
        "avg_wait_reduction_pct": round(((myopic_avg_w - look_avg_w) / max(myopic_avg_w, 0.01)) * 100.0, 1),
    }


def run_experiment_7_ore_grade_blending():
    db = create_memory_session()
    trucks, excavators, edges, params = build_mine_world(db, num_trucks=12, num_excavators=4, seed=707)
    dumps = db.query(DumpSite).filter(DumpSite.is_active == True).all()
    dumps[0].target_grade_min = 58.0
    dumps[0].target_grade_max = 62.0
    # Configure realistic ore grades: EX-01 (65% high), EX-02 (53.5% low), EX-03 (62.5% med-high), EX-04 (55% low)
    grades = [65.0, 53.5, 62.5, 55.0]
    for exc, g in zip(excavators, grades):
        exc.material_type = "ORE"
        exc.ore_grade_pct = g
        exc.max_queue_capacity = 8
    # Trigger high-grade EX-01 breakdown!
    excavators[0].status = "Breakdown"
    excavators[0].is_available = False
    db.commit()

    evals, _ = compute_cost_matrix(trucks, excavators, params, db)
    unblended = solve_cp_sat_allocation(trucks, excavators, evals, dump_sites=dumps, enable_grade_blending=False)
    blended = solve_cp_sat_allocation(trucks, excavators, evals, dump_sites=dumps, enable_grade_blending=True)

    exc_map = {e.id: e for e in excavators}
    truck_map = {t.id: t for t in trucks}

    def calc_grade(assign):
        num = sum(truck_map[t].payload_capacity_tonnes * exc_map[e].ore_grade_pct for t, e in assign.items())
        den = sum(truck_map[t].payload_capacity_tonnes for t in assign)
        return round(num / max(den, 1.0), 2)

    unblended_grade = calc_grade(unblended["assignments"])
    blended_grade = blended["achieved_grade_pct"]

    # Also test physically impossible blend (both high-grade EX-01 and EX-03 broken -> soft slack graceful fallback)
    excavators[2].status = "Breakdown"
    excavators[2].is_available = False
    db.commit()
    evals2, _ = compute_cost_matrix(trucks, excavators, params, db)
    fallback = solve_cp_sat_allocation(trucks, excavators, evals2, dump_sites=dumps, enable_grade_blending=True)
    db.close()

    return {
        "target_band_pct": [58.0, 62.0],
        "after_high_grade_breakdown_unblended_pct": unblended_grade,
        "after_high_grade_breakdown_blended_pct": blended_grade,
        "stayed_in_target_band": 58.0 <= (blended_grade or 0.0) <= 62.0,
        "extreme_breakdown_soft_slack_feasible": fallback["status"] == "completed",
        "extreme_breakdown_achieved_pct": fallback["achieved_grade_pct"],
        "extreme_breakdown_deviation_flag": fallback["grade_blend_deviation"],
    }


if __name__ == "__main__":
    output = {
        "experiment_1_safr_vs_baseline": run_experiment_1_safr_vs_baseline(),
        "experiment_2_lambda_pareto": run_experiment_2_lambda_pareto(),
        "experiment_3_scale_stress": run_experiment_3_scale_stress(),
        "experiment_4_compound_disruptions": run_experiment_4_compound_disruptions(),
        "experiment_5_coupled_vs_decoupled": run_experiment_5_coupled_vs_decoupled(),
        "experiment_6_lookahead_vs_myopic": run_experiment_6_lookahead_vs_myopic(),
        "experiment_7_ore_grade_blending": run_experiment_7_ore_grade_blending(),
    }
    print(json.dumps(output, indent=2))
