from sqlalchemy.orm import Session

from app.core.security import ROLE_DRIVER, hash_password
from app.core.config import get_settings
from app.models.equipment import DumpSite, EquipmentStatusHistory, Excavator, Truck, TruckPosition
from app.models.events import EventAffectedEquipment, OperationalEvent
from app.models.optimization import (
    AssignmentHistory,
    DispatchApproval,
    OptimizationParameters,
    OptimizationRecommendation,
    OptimizationRun,
    TruckAssignment,
)
from app.models.road_network import IntersectionReservation, RoadEdge, RoadNode, RouteHistory
from app.models.telemetry import FuelRecord, ProductionRecord
from app.models.user import Role, User
from app.services.driver_awareness import refresh_truck_active_route
from app.services.optimizer import run_initial_allocation
from app.services.safr_engine import apply_reallocation_decision


def seed_demonstration_dataset(db: Session) -> dict:
    """
    Seed a clearly labelled open-pit mine demonstration dataset (data_origin='demonstration')
    for UI & workflow verification. Never represents live mine telemetry.
    """
    if db.query(Truck).filter(Truck.data_origin == "demonstration").first():
        return {"status": "already_seeded", "message": "Demonstration dataset already present."}

    # 1. Road Network Nodes (Mount Whaleback Open-Pit Iron Ore Mine, Pilbara, WA)
    nodes_spec = [
        ("N-YARD", "Main Dispatch Yard", "yard", -23.3568, 119.6875, 560.0, False),
        ("N-INT1", "North Rim Haulage Junction", "intersection", -23.3602, 119.6795, 535.0, True),
        ("N-INT2", "Central Pit Switchback", "intersection", -23.3665, 119.6725, 455.0, True),
        ("N-INT3", "East Crusher Ramp", "intersection", -23.3645, 119.6845, 520.0, True),
        ("N-EX1", "West Pit Bench (EX-01)", "excavator", -23.3688, 119.6625, 385.0, False),
        ("N-EX2", "Deep Central Cut (EX-02)", "excavator", -23.3712, 119.6742, 345.0, False),
        ("N-EX3", "South-East Bench (EX-03)", "excavator", -23.3640, 119.6685, 415.0, False),
        ("N-DUMP1", "Primary Crusher Dump", "dump_site", -23.3595, 119.6925, 575.0, False),
    ]
    node_map = {}
    for code, name, ntype, lat, lon, elev, is_int in nodes_spec:
        node = db.query(RoadNode).filter(RoadNode.node_code == code).first()
        if not node:
            node = RoadNode(
                node_code=code,
                name=name,
                node_type=ntype,
                latitude=lat,
                longitude=lon,
                elevation_m=elev,
                is_intersection=is_int,
                data_origin="demonstration",
            )
            db.add(node)
            db.flush()
        node_map[code] = node

    # 2. Road Edges
    edges_spec = [
        ("E-01", "Yard to North Intersection", "N-YARD", "N-INT1", 0.85, 45.0, 42.0, 0.15),
        ("E-02", "Yard to West Bench", "N-YARD", "N-EX3", 0.90, 40.0, 38.0, 0.10),
        ("E-03", "North Int to Central Junction", "N-INT1", "N-INT2", 0.95, 45.0, 39.0, 0.25),
        ("E-04", "North Int to EX-01", "N-INT1", "N-EX1", 1.10, 40.0, 36.0, 0.15),
        ("E-05", "Central Junction to EX-01", "N-INT2", "N-EX1", 0.70, 40.0, 35.0, 0.20),
        ("E-06", "Central Junction to EX-02", "N-INT2", "N-EX2", 0.95, 45.0, 40.0, 0.15),
        ("E-07", "Central Junction to South Crusher Int", "N-INT2", "N-INT3", 1.05, 50.0, 42.0, 0.30),
        ("E-08", "South Crusher Int to EX-02", "N-INT3", "N-EX2", 1.20, 45.0, 40.0, 0.10),
        ("E-09", "South Crusher Int to Primary Dump", "N-INT3", "N-DUMP1", 0.75, 40.0, 35.0, 0.25),
        ("E-10", "West Bench to North Int", "N-EX3", "N-INT1", 0.80, 40.0, 37.0, 0.10),
    ]
    for ecode, ename, fcode, tcode, dist, max_s, cur_s, cong in edges_spec:
        if not db.query(RoadEdge).filter(RoadEdge.edge_code == ecode).first():
            db.add(
                RoadEdge(
                    edge_code=ecode,
                    name=ename,
                    from_node_id=node_map[fcode].id,
                    to_node_id=node_map[tcode].id,
                    distance_km=dist,
                    max_speed_kmh=max_s,
                    current_speed_kmh=cur_s,
                    congestion_level=cong,
                    road_condition="Good",
                    condition_factor=1.0,
                    is_available=True,
                    is_restricted=False,
                    is_bidirectional=True,
                    data_origin="demonstration",
                )
            )

    # 3. Dump Site
    dump = db.query(DumpSite).filter(DumpSite.site_code == "DUMP-01").first()
    if not dump:
        dump = DumpSite(
            site_code="DUMP-01",
            name="Primary Crusher Dump (Demo)",
            material_type="Iron Ore",
            latitude=-23.3595,
            longitude=119.6925,
            node_id=node_map["N-DUMP1"].id,
            data_origin="demonstration",
        )
        db.add(dump)
        db.flush()

    # 4. Excavators (3)
    excs_spec = [
        ("EX-01", "Hitachi EX3600 North (Demo)", 240.0, 48.0, "N-EX1", "North Bench Face", 6),
        ("EX-02", "Komatsu PC4000 East (Demo)", 240.0, 52.0, "N-EX2", "East Pit Cut", 6),
        ("EX-03", "CAT 6040 West (Demo)", 220.0, 42.0, "N-EX3", "West Ore Bench", 5),
    ]
    exc_objs = []
    for code, name, cap, rate, ncode, loc, qcap in excs_spec:
        exc = Excavator(
            excavator_code=code,
            name=name,
            loading_capacity_tonnes=cap,
            loading_rate_tonnes_per_min=rate,
            latitude=node_map[ncode].latitude,
            longitude=node_map[ncode].longitude,
            location_name=loc,
            node_id=node_map[ncode].id,
            status="Operational",
            is_available=True,
            max_queue_capacity=qcap,
            data_origin="demonstration",
        )
        db.add(exc)
        db.flush()
        exc_objs.append(exc)

    # 5. Haul Trucks (10)
    trucks_spec = [
        ("TRK-101", "Haul Truck 101 (Demo)", 150.0, 48.0, "N-YARD", "Available"),
        ("TRK-102", "Haul Truck 102 (Demo)", 150.0, 48.0, "N-INT1", "Available"),
        ("TRK-103", "Haul Truck 103 (Demo)", 180.0, 45.0, "N-INT2", "Available"),
        ("TRK-104", "Haul Truck 104 (Demo)", 180.0, 45.0, "N-INT3", "Available"),
        ("TRK-105", "Haul Truck 105 (Demo)", 220.0, 42.0, "N-YARD", "Available"),
        ("TRK-106", "Haul Truck 106 (Demo)", 220.0, 42.0, "N-INT1", "Available"),
        ("TRK-107", "Haul Truck 107 (Demo)", 150.0, 50.0, "N-INT2", "Available"),
        ("TRK-108", "Haul Truck 108 (Demo)", 150.0, 50.0, "N-EX3", "Available"),
        ("TRK-109", "Haul Truck 109 (Demo)", 180.0, 45.0, "N-DUMP1", "Available"),
        ("TRK-110", "Haul Truck 110 (Demo)", 180.0, 45.0, "N-INT3", "Available"),
    ]
    truck_objs = []
    for code, name, cap, spd, ncode, status in trucks_spec:
        tr = Truck(
            truck_code=code,
            name=name,
            payload_capacity_tonnes=cap,
            max_speed_kmh=spd,
            current_speed_kmh=25.0,
            latitude=node_map[ncode].latitude,
            longitude=node_map[ncode].longitude,
            current_location=node_map[ncode].name,
            current_node_id=node_map[ncode].id,
            assigned_dump_site_id=dump.id,
            status=status,
            estimated_fuel_level_pct=78.0,
            data_origin="demonstration",
            location_source="demonstration_dataset",
        )
        db.add(tr)
        db.flush()
        truck_objs.append(tr)

    # Seed baseline demonstration fuel & production records for analytics
    for idx, tr in enumerate(truck_objs):
        db.add(
            FuelRecord(
                truck_id=tr.id,
                activity_type="loaded_travel",
                duration_min=18.5 + idx,
                fuel_liters=19.2 + idx * 1.1,
                is_estimated=True,
                data_origin="demonstration",
            )
        )
        db.add(
            ProductionRecord(
                truck_id=tr.id,
                excavator_id=exc_objs[idx % len(exc_objs)].id,
                dump_site_id=dump.id,
                tonnes_hauled=tr.payload_capacity_tonnes,
                cycle_time_min=24.0 + (idx % 4) * 2.5,
                waiting_time_min=3.2 + (idx % 3) * 1.4,
                is_estimated=True,
                data_origin="demonstration",
            )
        )

    db.commit()

    # 6. Create environment-configured driver accounts linked to each demonstration truck
    driver_role = db.query(Role).filter(Role.name == ROLE_DRIVER).first()
    driver_password = get_settings().SEED_DRIVER_PASSWORD
    if driver_role and driver_password:
        for tr in truck_objs:
            suffix = tr.truck_code.replace("TRK-", "").lower()
            uname = f"driver{suffix}"
            if not db.query(User).filter(User.username == uname).first():
                db.add(
                    User(
                        username=uname,
                        email=f"{uname}@mining-fleet.local",
                        full_name=f"Driver ({tr.truck_code})",
                        hashed_password=hash_password(driver_password),
                        role_id=driver_role.id,
                        assigned_truck_id=tr.id,
                        is_active=True,
                    )
                )
        db.commit()

    return {
        "status": "seeded",
        "message": "Demonstration dataset seeded (clearly labelled as data_origin='demonstration').",
        "trucks": len(truck_objs),
        "excavators": len(exc_objs),
        "nodes": len(nodes_spec),
        "edges": len(edges_spec),
    }


def seed_complex_mine_dataset(db: Session, actor_user: User | None = None) -> dict:
    """
    Reset demonstration records and seed a complex multi-loop open-pit mine topology
    (14 nodes, 5 intersections, 24 haul road edges, 4 excavators, 2 dump sites, 12 trucks)
    with initial Min-Cost Flow allocation and A* routes ready for real-time simulation.
    """
    # Clear existing fleet/road/event records cleanly in FK order
    db.query(DispatchApproval).delete()
    db.query(OptimizationRecommendation).delete()
    db.query(AssignmentHistory).delete()
    db.query(TruckAssignment).delete()
    db.query(IntersectionReservation).delete()
    db.query(RouteHistory).delete()
    db.query(TruckPosition).delete()
    db.query(FuelRecord).delete()
    db.query(ProductionRecord).delete()
    db.query(EventAffectedEquipment).delete()
    db.query(OptimizationRun).delete()
    db.query(OperationalEvent).delete()
    db.query(EquipmentStatusHistory).delete()
    db.query(User).filter(User.assigned_truck_id.isnot(None)).update({"assigned_truck_id": None})
    db.query(Truck).delete()
    db.query(Excavator).delete()
    db.query(DumpSite).delete()
    db.query(RoadEdge).delete()
    db.query(RoadNode).delete()
    db.commit()

    # 1. 14 Road Nodes (Yard, 5 Intersections, 4 Excavator Benches, 2 Dump Sites, 2 Mid-Pit Junctions)
    nodes_spec = [
        ("N-YARD", "Main Dispatch Yard", "yard", -23.5160, 118.6060, False),
        ("N-INT1", "West Haulage Hub", "intersection", -23.5120, 118.6110, True),
        ("N-INT2", "North Ridge Junction", "intersection", -23.5050, 118.6140, True),
        ("N-INT3", "Central Pit Crossroads", "intersection", -23.5090, 118.6200, True),
        ("N-INT4", "East Bench Junction", "intersection", -23.5050, 118.6270, True),
        ("N-INT5", "South Crusher Hub", "intersection", -23.5160, 118.6240, True),
        ("N-JUNC1", "Deep Pit Switchback", "junction", -23.5135, 118.6175, False),
        ("N-JUNC2", "Upper Rim Bypass", "junction", -23.5015, 118.6215, False),
        ("N-EX1", "North High-Grade Bench (EX-01)", "excavator", -23.4995, 118.6145, False),
        ("N-EX2", "East Wall Cut (EX-02)", "excavator", -23.5020, 118.6330, False),
        ("N-EX3", "West Terraces (EX-03)", "excavator", -23.5070, 118.6050, False),
        ("N-EX4", "Deep Pit Floor (EX-04)", "excavator", -23.5125, 118.6295, False),
        ("N-DUMP1", "Primary Crusher #1", "dump_site", -23.5205, 118.6250, False),
        ("N-DUMP2", "West Waste & Stockpile", "dump_site", -23.5195, 118.6130, False),
    ]
    node_map = {}
    for code, name, ntype, lat, lon, is_int in nodes_spec:
        node = RoadNode(
            node_code=code, name=name, node_type=ntype,
            latitude=lat, longitude=lon, is_intersection=is_int, data_origin="demonstration",
        )
        db.add(node)
        db.flush()
        node_map[code] = node

    # 2. 24 Road Edges forming redundant multi-path loops + 2 constrained one-way pit ramps
    edges_spec = [
        ("E-01", "Yard Main Haul", "N-YARD", "N-INT1", 0.68, 50.0, 46.0, 0.10, True),
        ("E-02", "Yard South Bypass", "N-YARD", "N-DUMP2", 0.82, 45.0, 42.0, 0.10, True),
        ("E-03", "West Terrace Access", "N-INT1", "N-EX3", 0.83, 42.0, 39.0, 0.15, True),
        ("E-04", "West-North Spine", "N-INT1", "N-INT2", 0.84, 50.0, 44.0, 0.20, True),
        ("E-05", "West-Center Corridor", "N-INT1", "N-INT3", 0.98, 48.0, 42.0, 0.25, True),
        ("E-06", "West-Pit Switchback", "N-INT1", "N-JUNC1", 0.69, 40.0, 36.0, 0.15, True),
        ("E-07", "EX-03 North Connector", "N-EX3", "N-INT2", 0.95, 42.0, 38.0, 0.15, True),
        ("E-08", "North Bench Approach", "N-INT2", "N-EX1", 0.61, 40.0, 36.0, 0.15, True),
        ("E-09", "Upper Rim Loop West", "N-INT2", "N-JUNC2", 0.86, 48.0, 44.0, 0.10, True),
        ("E-10", "North-Center Link", "N-INT2", "N-INT3", 0.76, 45.0, 40.0, 0.25, True),
        ("E-11", "EX-01 Rim Bypass", "N-EX1", "N-JUNC2", 0.75, 42.0, 39.0, 0.10, True),
        ("E-12", "Upper Rim Loop East", "N-JUNC2", "N-INT4", 0.68, 48.0, 44.0, 0.15, True),
        ("E-13", "Center-East Haul", "N-INT3", "N-INT4", 0.84, 50.0, 43.0, 0.20, True),
        ("E-14", "Center-South Trunk", "N-INT3", "N-INT5", 0.88, 52.0, 44.0, 0.30, True),
        ("E-15", "Switchback Center Link", "N-JUNC1", "N-INT3", 0.56, 38.0, 34.0, 0.20, True),
        ("E-16", "Switchback South Link", "N-JUNC1", "N-INT5", 0.72, 42.0, 38.0, 0.15, True),
        ("E-17", "Switchback Dump Spur", "N-JUNC1", "N-DUMP2", 0.81, 45.0, 41.0, 0.10, True),
        ("E-18", "East Wall Bench Road", "N-INT4", "N-EX2", 0.70, 42.0, 38.0, 0.15, True),
        ("E-19", "East-Pit Floor Descent", "N-INT4", "N-EX4", 0.87, 36.0, 32.0, 0.20, True),
        ("E-20", "East-South Loop", "N-INT4", "N-INT5", 1.26, 50.0, 45.0, 0.20, True),
        ("E-21", "Deep Pit Exit Ramp", "N-EX4", "N-INT5", 0.68, 35.0, 31.0, 0.25, True),
        ("E-22", "Primary Crusher Entry", "N-INT5", "N-DUMP1", 0.51, 40.0, 36.0, 0.25, True),
        ("E-23", "Crusher-Stockpile Link", "N-INT5", "N-DUMP2", 1.19, 48.0, 44.0, 0.15, True),
        ("E-24", "East-Pit Express", "N-EX2", "N-EX4", 1.22, 40.0, 36.0, 0.10, False),  # One-way downward ramp
    ]
    for ecode, ename, fcode, tcode, dist, max_s, cur_s, cong, bidir in edges_spec:
        db.add(
            RoadEdge(
                edge_code=ecode, name=ename,
                from_node_id=node_map[fcode].id, to_node_id=node_map[tcode].id,
                distance_km=dist, max_speed_kmh=max_s, current_speed_kmh=cur_s,
                congestion_level=cong, road_condition="Good", condition_factor=1.0,
                is_available=True, is_restricted=False, is_bidirectional=bidir,
                data_origin="demonstration",
            )
        )
    db.flush()

    # 3. 2 Dump Sites
    d1 = DumpSite(
        site_code="DUMP-01", name="Primary Crusher #1", material_type="High-Grade Ore",
        latitude=node_map["N-DUMP1"].latitude, longitude=node_map["N-DUMP1"].longitude,
        node_id=node_map["N-DUMP1"].id, data_origin="demonstration",
    )
    d2 = DumpSite(
        site_code="DUMP-02", name="West Stockpile", material_type="Stockpile Ore",
        latitude=node_map["N-DUMP2"].latitude, longitude=node_map["N-DUMP2"].longitude,
        node_id=node_map["N-DUMP2"].id, data_origin="demonstration",
    )
    db.add_all([d1, d2])
    db.flush()

    # 4. 4 Excavators
    excs_spec = [
        ("EX-01", "Hitachi EX3600 North", 240.0, 52.0, "N-EX1", "North High-Grade Bench", 5),
        ("EX-02", "Komatsu PC4000 East", 240.0, 48.0, "N-EX2", "East Wall Cut", 5),
        ("EX-03", "CAT 6040 West", 200.0, 44.0, "N-EX3", "West Terraces", 5),
        ("EX-04", "Liebherr R9400 Deep Pit", 180.0, 40.0, "N-EX4", "Deep Pit Floor", 4),
    ]
    exc_objs = []
    for code, name, cap, rate, ncode, loc, qcap in excs_spec:
        exc = Excavator(
            excavator_code=code, name=name, loading_capacity_tonnes=cap,
            loading_rate_tonnes_per_min=rate,
            latitude=node_map[ncode].latitude, longitude=node_map[ncode].longitude,
            location_name=loc, node_id=node_map[ncode].id,
            status="Operational", is_available=True, max_queue_capacity=qcap,
            data_origin="demonstration",
        )
        db.add(exc)
        db.flush()
        exc_objs.append(exc)

    # 5. 12 Haul Trucks spread across network
    from datetime import datetime, timezone
    now_utc = datetime.now(timezone.utc)
    trucks_spec = [
        ("TRK-101", "Haul Truck 101", 150.0, 48.0, "N-YARD", d1.id, 45.0),
        ("TRK-102", "Haul Truck 102", 150.0, 48.0, "N-INT1", d1.id, 90.0),
        ("TRK-103", "Haul Truck 103", 180.0, 46.0, "N-INT2", d1.id, 135.0),
        ("TRK-104", "Haul Truck 104", 180.0, 46.0, "N-INT3", d1.id, 180.0),
        ("TRK-105", "Haul Truck 105", 220.0, 42.0, "N-INT4", d1.id, 270.0),
        ("TRK-106", "Haul Truck 106", 220.0, 42.0, "N-INT5", d1.id, 0.0),
        ("TRK-107", "Haul Truck 107", 140.0, 50.0, "N-JUNC1", d2.id, 60.0),
        ("TRK-108", "Haul Truck 108", 160.0, 48.0, "N-JUNC2", d1.id, 120.0),
        ("TRK-109", "Haul Truck 109", 180.0, 45.0, "N-EX3", d2.id, 45.0),
        ("TRK-110", "Haul Truck 110", 160.0, 47.0, "N-DUMP1", d1.id, 315.0),
        ("TRK-111", "Haul Truck 111", 140.0, 52.0, "N-DUMP2", d2.id, 20.0),
        ("TRK-112", "Haul Truck 112", 200.0, 44.0, "N-YARD", d1.id, 75.0),
    ]
    truck_objs = []
    for code, name, cap, spd, ncode, dump_id, hdg in trucks_spec:
        tr = Truck(
            truck_code=code, name=name, payload_capacity_tonnes=cap, max_speed_kmh=spd,
            current_speed_kmh=28.0, heading_deg=hdg,
            latitude=node_map[ncode].latitude, longitude=node_map[ncode].longitude,
            current_location=node_map[ncode].name, current_node_id=node_map[ncode].id,
            assigned_dump_site_id=dump_id, status="Available", estimated_fuel_level_pct=82.0,
            data_origin="demonstration", location_source="demonstration_simulator",
            last_gps_at=now_utc,
        )
        db.add(tr)
        db.flush()
        truck_objs.append(tr)

    # Link driver101..driver112 accounts
    driver_role = db.query(Role).filter(Role.name == ROLE_DRIVER).first()
    driver_password = get_settings().SEED_DRIVER_PASSWORD
    if driver_role and driver_password:
        for tr in truck_objs:
            suffix = tr.truck_code.replace("TRK-", "").lower()
            uname = f"driver{suffix}"
            usr = db.query(User).filter(User.username == uname).first()
            if usr:
                usr.assigned_truck_id = tr.id
                usr.is_active = True
            else:
                db.add(
                    User(
                        username=uname,
                        email=f"{uname}@mining-fleet.local",
                        full_name=f"Driver ({tr.truck_code})",
                        hashed_password=hash_password(driver_password),
                        role_id=driver_role.id,
                        assigned_truck_id=tr.id,
                        is_active=True,
                    )
                )

    db.commit()

    # 6. Run initial OR-Tools allocation and compute A* routes immediately
    params = (
        db.query(OptimizationParameters)
        .filter(OptimizationParameters.is_active == True)
        .order_by(OptimizationParameters.version.desc())
        .first()
    )
    user = actor_user or db.query(User).order_by(User.id.asc()).first()
    if params and user:
        res = run_initial_allocation(db=db, params=params, use_cp_sat=False)
        if res["status"] == "completed":
            assignments = res["assignments"]
            evaluations = res["evaluations"]
            run = OptimizationRun(
                run_type="initial_allocation",
                solver_used=res["solver"],
                status=res["status"],
                triggered_by_user=user.username,
                parameter_version=params.version,
                affected_truck_ids=list(assignments.keys()),
                preserved_truck_ids=[],
                assignments_changed_count=len(assignments),
                total_cost=res["total_cost"],
                execution_duration_ms=res["duration_ms"],
                approval_status="Pending",
            )
            db.add(run)
            db.flush()
            for tid, eid in assignments.items():
                ev = evaluations[(tid, eid)]
                db.add(
                    OptimizationRecommendation(
                        optimization_run_id=run.id,
                        truck_id=tid,
                        previous_excavator_id=None,
                        recommended_excavator_id=eid,
                        is_affected=True,
                        is_changed=True,
                        distance_km=ev.distance_km,
                        estimated_travel_min=ev.travel_time_min,
                        estimated_queue_min=ev.waiting_time_min,
                        estimated_fuel_liters=ev.fuel_liters,
                        assignment_cost=ev.normalized_cost,
                        reason="Complex mine initial allocation",
                    )
                )
            db.commit()
            db.refresh(run)
            apply_reallocation_decision(
                db=db,
                run=run,
                decision="Approved",
                user=user,
                notes="Initial allocation for complex mine demonstration network.",
                is_auto=True,
            )
            for tr in truck_objs:
                db.refresh(tr)
                tr.status = "Traveling to excavator"
                refresh_truck_active_route(db, tr)
            db.commit()

    return {
        "status": "seeded_complex",
        "message": "Complex open-pit mine network loaded (data_origin='demonstration').",
        "trucks": len(truck_objs),
        "excavators": len(exc_objs),
        "dump_sites": 2,
        "nodes": len(nodes_spec),
        "edges": len(edges_spec),
    }

