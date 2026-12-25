import json
import math
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Set, Tuple
import networkx as nx
from sqlalchemy.orm import Session

from app.models.equipment import DumpSite, Excavator, Truck
from app.models.optimization import OptimizationParameters, TruckAssignment
from app.models.road_network import IntersectionReservation, RoadEdge, RoadNode, RouteHistory
from app.services.fuel_waiting import estimate_excavator_waiting_time_min
from app.services.gps_service import (
    ensure_utc,
    evaluate_gps_freshness,
    get_stale_gps_threshold_sec,
    resolve_road_position,
)
from app.services.intersection import INTERSECTION_SAFETY_DISCLAIMER, schedule_intersection_reservations
from app.services.routing_engine import RoadNetworkRouter, haversine_km

TRAFFIC_SAFETY_DISCLAIMER = (
    "Traffic awareness and proximity alerts are decision-support warnings only and are NOT certified "
    "collision-avoidance systems. Never replace vehicle safety interlocks or site traffic rules. "
    + INTERSECTION_SAFETY_DISCLAIMER
)

CARDINAL_DIRECTIONS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]


def initial_bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Compute compass bearing in [0, 360) degrees from point 1 to point 2."""
    if abs(lat1 - lat2) < 1e-9 and abs(lon1 - lon2) < 1e-9:
        return 0.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dlon = math.radians(lon2 - lon1)
    y = math.sin(dlon) * math.cos(phi2)
    x = math.cos(phi1) * math.sin(phi2) - math.sin(phi1) * math.cos(phi2) * math.cos(dlon)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0


def signed_angle_diff_deg(from_deg: float, to_deg: float) -> float:
    """Signed shortest angle difference in (-180, 180]: positive = turn right, negative = turn left."""
    return (to_deg - from_deg + 180.0) % 360.0 - 180.0


def angle_diff_deg(a: float, b: float) -> float:
    return abs(signed_angle_diff_deg(a, b))


def cardinal_direction(heading_deg: Optional[float]) -> Optional[str]:
    if heading_deg is None or not math.isfinite(heading_deg):
        return None
    idx = int(((heading_deg % 360.0) + 22.5) // 45.0) % 8
    return CARDINAL_DIRECTIONS[idx]


def classify_turn(prev_bearing: float, next_bearing: float) -> str:
    diff = signed_angle_diff_deg(prev_bearing, next_bearing)
    adiff = abs(diff)
    if adiff < 20.0:
        return "Continue straight"
    if adiff < 65.0:
        return "Bear right" if diff > 0 else "Bear left"
    if adiff < 135.0:
        return "Turn right" if diff > 0 else "Turn left"
    return "Sharp right" if diff > 0 else "Sharp left"


def _get_congestion_threshold(db: Session) -> float:
    params = (
        db.query(OptimizationParameters)
        .filter(OptimizationParameters.is_active == True)
        .order_by(OptimizationParameters.version.desc())
        .first()
    )
    return float(params.congestion_threshold) if params else 0.75


def _edge_between(edges: List[RoadEdge], u: int, v: int) -> Optional[RoadEdge]:
    for e in edges:
        if e.from_node_id == u and e.to_node_id == v:
            return e
        if e.is_bidirectional and e.from_node_id == v and e.to_node_id == u:
            return e
    return None


def _physical_shortest_node_path(
    nodes: Dict[int, RoadNode],
    edges: List[RoadEdge],
    start_node_id: int,
    end_node_id: int,
) -> Optional[List[int]]:
    """Shortest-distance path ignoring closures/restrictions to detect when A* is taking an alternative route."""
    g = nx.DiGraph()
    for nid in nodes:
        g.add_node(nid)
    for e in edges:
        g.add_edge(e.from_node_id, e.to_node_id, weight=e.distance_km)
        if e.is_bidirectional:
            g.add_edge(e.to_node_id, e.from_node_id, weight=e.distance_km)
    try:
        return nx.shortest_path(g, start_node_id, end_node_id, weight="weight")
    except (nx.NetworkXNoPath, nx.NodeNotFound):
        return None


def _build_navigation_payload(
    db: Session,
    my_truck: Truck,
    road_pos: Dict[str, Any],
    destination_type: str,
    target_node_id: Optional[int],
    destination_name: Optional[str],
    router: RoadNetworkRouter,
    all_edges: List[RoadEdge],
    congestion_threshold: float,
) -> Dict[str, Any]:
    edge_by_id = {e.id: e for e in all_edges}
    start_node_id = my_truck.current_node_id or road_pos.get("current_node_id")

    # Detect whether any cached route in current_route_json is now outdated or invalidated
    previous_route_invalidated = False
    invalidation_reasons: List[str] = []
    if my_truck.current_route_json:
        try:
            cached = json.loads(my_truck.current_route_json)
            cached_edges = cached.get("edge_path") or []
            cached_nodes = cached.get("node_path") or []
            for eid in cached_edges:
                ed = edge_by_id.get(eid)
                if ed and (not ed.is_available or ed.is_restricted):
                    previous_route_invalidated = True
                    invalidation_reasons.append(f"Road {ed.edge_code} ({ed.name}) is closed or restricted.")
            if target_node_id and cached_nodes and cached_nodes[-1] != target_node_id:
                previous_route_invalidated = True
                invalidation_reasons.append("Assigned destination changed; outdated route cleared.")
            if target_node_id is None and cached_nodes:
                previous_route_invalidated = True
                invalidation_reasons.append("Truck no longer has an active destination.")
        except Exception:
            pass

    if not target_node_id or not destination_name:
        return {
            "route": None,
            "route_status": "no_destination",
            "is_alternative_route": False,
            "alternative_reason": None,
            "previous_route_invalidated": previous_route_invalidated,
            "invalidation_reasons": invalidation_reasons,
            "waypoints": [],
            "segments": [],
            "turn_by_turn": [],
            "next_turn": None,
            "remaining_distance_km": 0.0,
            "estimated_arrival_min": 0.0,
            "congested_segments": [],
            "blocked_segments": [
                {"edge_id": e.id, "edge_code": e.edge_code, "name": e.name}
                for e in all_edges
                if not e.is_available or e.is_restricted
            ],
        }

    if not start_node_id:
        return {
            "route": None,
            "route_status": "insufficient_gps_for_routing",
            "is_alternative_route": False,
            "alternative_reason": None,
            "previous_route_invalidated": previous_route_invalidated,
            "invalidation_reasons": invalidation_reasons + ["Current road node unknown from GPS."],
            "waypoints": [],
            "segments": [],
            "turn_by_turn": [],
            "next_turn": None,
            "remaining_distance_km": 0.0,
            "estimated_arrival_min": 0.0,
            "congested_segments": [],
            "blocked_segments": [
                {"edge_id": e.id, "edge_code": e.edge_code, "name": e.name}
                for e in all_edges
                if not e.is_available or e.is_restricted
            ],
        }

    route_res = router.find_shortest_path(start_node_id, target_node_id)

    # Check if physical shortest path differs due to closed/restricted edges -> alternative route
    is_alternative = False
    alternative_reasons: List[str] = []
    blocked_avoided: List[Dict[str, Any]] = []
    phys_path = _physical_shortest_node_path(router.nodes, all_edges, start_node_id, target_node_id)
    if phys_path and len(phys_path) >= 2:
        for u, v in zip(phys_path[:-1], phys_path[1:]):
            ed = _edge_between(all_edges, u, v)
            if ed and (not ed.is_available or ed.is_restricted):
                blocked_avoided.append({"edge_id": ed.id, "edge_code": ed.edge_code, "name": ed.name})

    if not route_res["reachable"]:
        return {
            "route": route_res,
            "route_status": "blocked_unreachable",
            "is_alternative_route": False,
            "alternative_reason": None,
            "previous_route_invalidated": True,
            "invalidation_reasons": invalidation_reasons + [route_res["reason"]],
            "waypoints": [],
            "segments": [],
            "turn_by_turn": [],
            "next_turn": None,
            "remaining_distance_km": 0.0,
            "estimated_arrival_min": 0.0,
            "congested_segments": [],
            "blocked_segments": blocked_avoided
            or [
                {"edge_id": e.id, "edge_code": e.edge_code, "name": e.name}
                for e in all_edges
                if not e.is_available or e.is_restricted
            ],
        }

    if blocked_avoided and phys_path != route_res["node_path"]:
        is_alternative = True
        names = ", ".join(b["edge_code"] for b in blocked_avoided)
        alternative_reasons.append(f"Alternative A* route active avoiding closed/restricted road(s): {names}.")
    elif previous_route_invalidated:
        is_alternative = True
        alternative_reasons.extend(invalidation_reasons)

    waypoints = []
    for nid in route_res["node_path"]:
        nd = router.nodes.get(nid)
        if nd:
            waypoints.append(
                {
                    "node_id": nd.id,
                    "node_code": nd.node_code,
                    "name": nd.name,
                    "node_type": nd.node_type,
                    "is_intersection": nd.is_intersection,
                    "latitude": nd.latitude,
                    "longitude": nd.longitude,
                }
            )

    segments = []
    congested_segments = []
    for u, v, eid in zip(route_res["node_path"][:-1], route_res["node_path"][1:], route_res["edge_path"]):
        ed = edge_by_id.get(eid)
        if not ed:
            continue
        seg = {
            "edge_id": ed.id,
            "edge_code": ed.edge_code,
            "name": ed.name,
            "from_node_id": u,
            "to_node_id": v,
            "distance_km": ed.distance_km,
            "current_speed_kmh": ed.current_speed_kmh,
            "max_speed_kmh": ed.max_speed_kmh,
            "congestion_level": ed.congestion_level,
            "road_condition": ed.road_condition,
            "is_available": ed.is_available,
            "is_restricted": ed.is_restricted,
        }
        segments.append(seg)
        if ed.congestion_level >= congestion_threshold or ed.congestion_level >= 0.5:
            congested_segments.append(seg)

    # Turn-by-turn instructions
    turn_by_turn: List[Dict[str, Any]] = []
    prev_bearing: Optional[float] = None
    for idx, seg in enumerate(segments):
        n_from = router.nodes.get(seg["from_node_id"])
        n_to = router.nodes.get(seg["to_node_id"])
        if not n_from or not n_to:
            continue
        seg_bearing = initial_bearing_deg(n_from.latitude, n_from.longitude, n_to.latitude, n_to.longitude)
        if idx == 0:
            action = f"Head {cardinal_direction(seg_bearing) or ''}".strip()
        else:
            action = classify_turn(prev_bearing, seg_bearing) if prev_bearing is not None else "Continue"
        turn_by_turn.append(
            {
                "step": idx + 1,
                "action": action,
                "instruction": f"{action} on {seg['name']} ({seg['edge_code']}) toward {n_to.name}",
                "edge_id": seg["edge_id"],
                "edge_code": seg["edge_code"],
                "road_name": seg["name"],
                "junction_node_id": n_from.id,
                "junction_name": n_from.name,
                "is_intersection": n_from.is_intersection,
                "to_node_id": n_to.id,
                "to_node_name": n_to.name,
                "distance_km": seg["distance_km"],
                "congestion_level": seg["congestion_level"],
            }
        )
        prev_bearing = seg_bearing

    turn_by_turn.append(
        {
            "step": len(turn_by_turn) + 1,
            "action": "Arrive",
            "instruction": f"Arrive at {destination_name} ({destination_type.replace('_', ' ')})",
            "edge_id": None,
            "edge_code": None,
            "road_name": None,
            "junction_node_id": target_node_id,
            "junction_name": destination_name,
            "is_intersection": False,
            "to_node_id": target_node_id,
            "to_node_name": destination_name,
            "distance_km": 0.0,
            "congestion_level": 0.0,
        }
    )

    next_turn = turn_by_turn[1] if len(turn_by_turn) > 1 else turn_by_turn[0]

    # Remaining distance adjusted for current GPS along first leg when on-network
    remaining_km = float(route_res["total_distance_km"])
    if len(waypoints) >= 2 and road_pos.get("sufficient"):
        first_seg_dist = segments[0]["distance_km"]
        dist_to_next_wp = haversine_km(
            my_truck.latitude,
            my_truck.longitude,
            waypoints[1]["latitude"],
            waypoints[1]["longitude"],
        )
        if dist_to_next_wp < first_seg_dist:
            remaining_km = max(0.0, remaining_km - (first_seg_dist - dist_to_next_wp))

    speed_scale = 40.0 / max(my_truck.max_speed_kmh, 10.0)
    ratio = (remaining_km / route_res["total_distance_km"]) if route_res["total_distance_km"] > 0 else 1.0
    eta_min = round(route_res["estimated_travel_min"] * speed_scale * ratio, 2)

    return {
        "route": route_res,
        "route_status": "alternative_route_active" if is_alternative else "active",
        "is_alternative_route": is_alternative,
        "alternative_reason": " ".join(alternative_reasons) if alternative_reasons else None,
        "previous_route_invalidated": previous_route_invalidated,
        "invalidation_reasons": invalidation_reasons,
        "waypoints": waypoints,
        "segments": segments,
        "turn_by_turn": turn_by_turn,
        "next_turn": next_turn,
        "remaining_distance_km": round(remaining_km, 3),
        "estimated_arrival_min": eta_min,
        "congested_segments": congested_segments,
        "blocked_segments": blocked_avoided,
    }


def _classify_relative_movement(
    my_truck: Truck,
    peer: Truck,
    my_route_nodes: Set[int],
    peer_route_nodes: Set[int],
    my_road_edge_id: Optional[int],
    peer_road_edge_id: Optional[int],
) -> str:
    my_spd = float(my_truck.current_speed_kmh or 0.0)
    peer_spd = float(peer.current_speed_kmh or 0.0)
    if my_spd < 1.0 and peer_spd < 1.0:
        return "stationary"

    bearing_me_to_peer = initial_bearing_deg(my_truck.latitude, my_truck.longitude, peer.latitude, peer.longitude)
    bearing_peer_to_me = (bearing_me_to_peer + 180.0) % 360.0

    v_my_toward = 0.0
    if my_truck.heading_deg is not None and my_spd >= 1.0:
        v_my_toward = my_spd * math.cos(math.radians(signed_angle_diff_deg(my_truck.heading_deg, bearing_me_to_peer)))

    v_peer_toward = 0.0
    if peer.heading_deg is not None and peer_spd >= 1.0:
        v_peer_toward = peer_spd * math.cos(math.radians(signed_angle_diff_deg(peer.heading_deg, bearing_peer_to_me)))

    v_close = v_my_toward + v_peer_toward

    # Check crossing: roughly perpendicular headings or intersecting upcoming routes on different edges
    if my_truck.heading_deg is not None and peer.heading_deg is not None and my_spd >= 1.0 and peer_spd >= 1.0:
        rel_heading = angle_diff_deg(my_truck.heading_deg, peer.heading_deg)
        if 45.0 <= rel_heading <= 135.0:
            return "crossing"
        if rel_heading <= 35.0 and abs(v_close) < 5.0:
            return "same_direction"

    shared_nodes = my_route_nodes.intersection(peer_route_nodes)
    if shared_nodes and my_road_edge_id != peer_road_edge_id and peer_spd >= 1.0:
        return "crossing"

    if v_close > 2.0:
        return "approaching"
    if v_close < -2.0:
        return "moving_away"
    if peer_spd < 1.0:
        return "stationary"
    return "same_direction"


def _build_nearby_trucks(
    db: Session,
    my_truck: Truck,
    other_trucks: List[Truck],
    exc_map: Dict[int, Excavator],
    my_route_nodes: Set[int],
    my_road_edge_id: Optional[int],
    stale_threshold_sec: int,
    nearby_radius_km: float,
    now: datetime,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    enriched_all: List[Dict[str, Any]] = []

    for peer in other_trucks:
        dist_km = haversine_km(my_truck.latitude, my_truck.longitude, peer.latitude, peer.longitude)
        freshness = evaluate_gps_freshness(peer, stale_threshold_sec, now=now)
        peer_road = resolve_road_position(db, peer.latitude, peer.longitude)

        peer_route_nodes: Set[int] = set()
        peer_route_edges: Set[int] = set()
        if peer.current_route_json:
            try:
                pr = json.loads(peer.current_route_json)
                peer_route_nodes = set(pr.get("node_path") or [])
                peer_route_edges = set(pr.get("edge_path") or [])
            except Exception:
                pass

        movement_status = _classify_relative_movement(
            my_truck=my_truck,
            peer=peer,
            my_route_nodes=my_route_nodes,
            peer_route_nodes=peer_route_nodes,
            my_road_edge_id=my_road_edge_id,
            peer_road_edge_id=peer_road.get("current_edge_id"),
        )

        entry = {
            "id": peer.id,
            "truck_code": peer.truck_code,
            "name": peer.name,
            "status": peer.status,
            "current_location": peer.current_location,
            "latitude": peer.latitude,
            "longitude": peer.longitude,
            "distance_km": round(dist_km, 3),
            "distance_m": round(dist_km * 1000.0, 1),
            "is_nearby": dist_km <= nearby_radius_km,
            "current_speed_kmh": round(float(peer.current_speed_kmh or 0.0), 1),
            "heading_deg": peer.heading_deg,
            "direction_cardinal": cardinal_direction(peer.heading_deg),
            "movement_status": movement_status,
            "assigned_excavator_id": peer.assigned_excavator_id,
            "assigned_excavator_code": exc_map[peer.assigned_excavator_id].excavator_code if peer.assigned_excavator_id in exc_map else None,
            "assigned_excavator_location": exc_map[peer.assigned_excavator_id].location_name if peer.assigned_excavator_id in exc_map else None,
            "current_edge_id": peer_road.get("current_edge_id"),
            "current_edge_code": peer_road.get("current_edge_code"),
            "current_node_id": peer_road.get("current_node_id") or peer.current_node_id,
            "route_node_ids": sorted(list(peer_route_nodes)),
            "route_edge_ids": sorted(list(peer_route_edges)),
            "data_origin": peer.data_origin,
            "is_stale": freshness["is_stale"],
            "is_live_gps": freshness["is_live_gps"],
            "position_age_sec": freshness["position_age_sec"],
            "last_gps_at": peer.last_gps_at,
            "last_updated": peer.last_updated,
        }
        enriched_all.append(entry)

    enriched_all.sort(key=lambda x: x["distance_km"])
    nearby_only = [t for t in enriched_all if t["is_nearby"]]
    return nearby_only, enriched_all


def _detect_traffic_conflicts(
    db: Session,
    my_truck: Truck,
    my_freshness: Dict[str, Any],
    my_road_pos: Dict[str, Any],
    navigation: Dict[str, Any],
    nearby_trucks: List[Dict[str, Any]],
    all_edges: List[RoadEdge],
    nodes_map: Dict[int, RoadNode],
    destination_type: str,
    target_exc: Optional[Excavator],
    target_dump: Optional[DumpSite],
    all_active_trucks: List[Truck],
    congestion_threshold: float,
    now: datetime,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    alerts: List[Dict[str, Any]] = []
    route_node_ids: List[int] = (navigation.get("route") or {}).get("node_path") or []
    route_edge_ids: List[int] = (navigation.get("route") or {}).get("edge_path") or []
    route_node_set = set(route_node_ids)
    route_edge_set = set(route_edge_ids)
    edge_by_id = {e.id: e for e in all_edges}

    # 1. Road closure / alternative route / blocked route warnings
    if navigation["route_status"] == "blocked_unreachable":
        alerts.append(
            {
                "alert_type": "route_blocked",
                "severity": "Critical",
                "title": "Destination Route Blocked",
                "message": "No passable route to destination due to road closures. Hold safely and await dispatch update.",
                "related_truck_ids": [],
                "related_node_id": None,
                "related_edge_id": None,
                "audible_alert": True,
                "safety_disclaimer": TRAFFIC_SAFETY_DISCLAIMER,
            }
        )
    elif navigation["is_alternative_route"]:
        alerts.append(
            {
                "alert_type": "alternative_route",
                "severity": "Warning",
                "title": "Alternative Route Active",
                "message": navigation.get("alternative_reason") or "Follow updated route avoiding closed road segments.",
                "related_truck_ids": [],
                "related_node_id": None,
                "related_edge_id": None,
                "audible_alert": True,
                "safety_disclaimer": TRAFFIC_SAFETY_DISCLAIMER,
            }
        )

    # 2. Congested road entry (current edge or upcoming route segments)
    my_edge_id = my_road_pos.get("current_edge_id")
    if my_edge_id and my_edge_id in edge_by_id:
        cur_edge = edge_by_id[my_edge_id]
        if cur_edge.congestion_level >= congestion_threshold:
            alerts.append(
                {
                    "alert_type": "congested_road",
                    "severity": "Warning",
                    "title": f"High Congestion on {cur_edge.edge_code}",
                    "message": f"Current segment {cur_edge.name} has {int(cur_edge.congestion_level * 100)}% congestion (est. speed {cur_edge.current_speed_kmh} km/h).",
                    "related_truck_ids": [],
                    "related_node_id": None,
                    "related_edge_id": cur_edge.id,
                    "audible_alert": False,
                    "safety_disclaimer": TRAFFIC_SAFETY_DISCLAIMER,
                }
            )
    for seg in navigation.get("congested_segments") or []:
        if seg["edge_id"] == my_edge_id:
            continue
        alerts.append(
            {
                "alert_type": "congested_road_ahead",
                "severity": "Warning" if seg["congestion_level"] >= congestion_threshold else "Info",
                "title": f"Congestion Ahead on {seg['edge_code']}",
                "message": f"{seg['name']} has {int(seg['congestion_level'] * 100)}% congestion.",
                "related_truck_ids": [],
                "related_node_id": None,
                "related_edge_id": seg["edge_id"],
                "audible_alert": False,
                "safety_disclaimer": TRAFFIC_SAFETY_DISCLAIMER,
            }
        )

    # 3. Intersection reservation & convergence detection
    my_reservations = (
        db.query(IntersectionReservation)
        .filter(
            IntersectionReservation.truck_id == my_truck.id,
            IntersectionReservation.status.in_(["Reserved", "Active", "Conflict_Delayed"]),
        )
        .order_by(IntersectionReservation.estimated_arrival.asc())
        .all()
    )
    reservations_out = [
        {
            "id": r.id,
            "node_id": r.node_id,
            "node_code": nodes_map[r.node_id].node_code if r.node_id in nodes_map else None,
            "node_name": nodes_map[r.node_id].name if r.node_id in nodes_map else None,
            "movement_direction": r.movement_direction,
            "estimated_arrival": r.estimated_arrival,
            "reserved_until": r.reserved_until,
            "waiting_delay_sec": r.waiting_delay_sec,
            "status": r.status,
        }
        for r in my_reservations
    ]

    for r in my_reservations:
        if r.status == "Conflict_Delayed":
            nd = nodes_map.get(r.node_id)
            alerts.append(
                {
                    "alert_type": "intersection_conflict",
                    "severity": "Warning",
                    "title": f"Intersection Delay at {nd.node_code if nd else r.node_id}",
                    "message": f"Scheduled passage delayed by {r.waiting_delay_sec}s due to conflicting truck reservation.",
                    "related_truck_ids": [],
                    "related_node_id": r.node_id,
                    "related_edge_id": None,
                    "audible_alert": True,
                    "safety_disclaimer": TRAFFIC_SAFETY_DISCLAIMER,
                }
            )

    # Check peer reservations & route convergence at upcoming intersections on my route
    upcoming_intersections = [
        nid for nid in route_node_ids if nid in nodes_map and nodes_map[nid].is_intersection
    ]
    if my_road_pos.get("nearest_intersection"):
        ni_id = my_road_pos["nearest_intersection"]["node_id"]
        if ni_id not in upcoming_intersections:
            upcoming_intersections.append(ni_id)

    if upcoming_intersections:
        peer_reservations = (
            db.query(IntersectionReservation)
            .filter(
                IntersectionReservation.truck_id != my_truck.id,
                IntersectionReservation.node_id.in_(upcoming_intersections),
                IntersectionReservation.status.in_(["Reserved", "Active", "Conflict_Delayed"]),
                IntersectionReservation.reserved_until >= now - timedelta(seconds=30),
            )
            .all()
        )
        peer_by_id = {p["id"]: p for p in nearby_trucks}
        my_windows_by_node: Dict[int, List[Tuple[datetime, datetime]]] = {}
        for r in my_reservations:
            my_windows_by_node.setdefault(r.node_id, []).append(
                (ensure_utc(r.estimated_arrival), ensure_utc(r.reserved_until))
            )

        seen_intersection_peers: Set[Tuple[int, int]] = set()
        for pr in peer_reservations:
            key = (pr.node_id, pr.truck_id)
            if key in seen_intersection_peers:
                continue
            pr_start = ensure_utc(pr.estimated_arrival)
            pr_end = ensure_utc(pr.reserved_until)
            my_wins = my_windows_by_node.get(pr.node_id)
            if my_wins:
                overlaps = any(
                    pr_start <= w_end + timedelta(seconds=120)
                    and pr_end >= w_start - timedelta(seconds=120)
                    for w_start, w_end in my_wins
                )
            else:
                overlaps = pr_start <= now + timedelta(seconds=180) and pr_end >= now - timedelta(seconds=30)
            if not overlaps:
                continue

            seen_intersection_peers.add(key)
            peer_info = peer_by_id.get(pr.truck_id)
            nd = nodes_map.get(pr.node_id)
            alerts.append(
                {
                    "alert_type": "intersection_approach",
                    "severity": "Warning",
                    "title": f"Shared Intersection {nd.node_code if nd else pr.node_id}",
                    "message": (
                        f"{peer_info['truck_code'] if peer_info else f'Truck #{pr.truck_id}'} "
                        f"also has an active passage window at {nd.name if nd else 'intersection'}."
                    ),
                    "related_truck_ids": [pr.truck_id],
                    "related_node_id": pr.node_id,
                    "related_edge_id": None,
                    "audible_alert": True,
                    "safety_disclaimer": TRAFFIC_SAFETY_DISCLAIMER,
                }
            )

    # 4. Truck-to-truck peer traffic awareness (approaching, opposite direction, following closely, crossing)
    my_spd = float(my_truck.current_speed_kmh or 0.0)
    for peer in nearby_trucks:
        peer_id = peer["id"]
        dist_km = peer["distance_km"]
        peer_edge_id = peer["current_edge_id"]
        peer_hdg = peer["heading_deg"]

        # Shared intersection convergence from routes even without reservations
        shared_ints = set(upcoming_intersections).intersection(set(peer["route_node_ids"]))
        if shared_ints and peer["movement_status"] in ("approaching", "crossing") and dist_km <= 1.2:
            int_id = next(iter(shared_ints))
            nd = nodes_map.get(int_id)
            alerts.append(
                {
                    "alert_type": "intersection_convergence",
                    "severity": "Warning" if dist_km > 0.35 else "Critical",
                    "title": f"Truck Approaching Intersection {nd.node_code if nd else ''}".strip(),
                    "message": f"{peer['truck_code']} ({peer['distance_m']} m away) is {peer['movement_status']} toward {nd.name if nd else 'intersection'}.",
                    "related_truck_ids": [peer_id],
                    "related_node_id": int_id,
                    "related_edge_id": None,
                    "audible_alert": True,
                    "safety_disclaimer": TRAFFIC_SAFETY_DISCLAIMER,
                }
            )

        # Opposite direction on constrained or shared road
        if (
            my_truck.heading_deg is not None
            and peer_hdg is not None
            and angle_diff_deg(my_truck.heading_deg, peer_hdg) >= 135.0
            and dist_km <= 0.8
            and (
                (my_edge_id is not None and my_edge_id == peer_edge_id)
                or bool(route_edge_set.intersection(set(peer["route_edge_ids"])))
            )
        ):
            shared_edge = edge_by_id.get(my_edge_id) if my_edge_id else None
            constrained = bool(shared_edge and (not shared_edge.is_bidirectional or shared_edge.is_restricted or shared_edge.congestion_level >= 0.5))
            alerts.append(
                {
                    "alert_type": "opposite_direction_traffic",
                    "severity": "Critical" if (dist_km <= 0.4 or constrained) else "Warning",
                    "title": f"Oncoming Truck {peer['truck_code']}",
                    "message": (
                        f"{peer['truck_code']} is traveling in the opposite direction "
                        f"({peer['distance_m']} m away{f' on {shared_edge.edge_code}' if shared_edge else ''})."
                    ),
                    "related_truck_ids": [peer_id],
                    "related_node_id": None,
                    "related_edge_id": my_edge_id,
                    "audible_alert": True,
                    "safety_disclaimer": TRAFFIC_SAFETY_DISCLAIMER,
                }
            )

        # Following too closely (only when both trucks have fresh/reliable GPS & speed)
        if (
            not my_freshness["is_stale"]
            and not peer["is_stale"]
            and my_spd > 5.0
            and my_truck.heading_deg is not None
            and peer_hdg is not None
        ):
            bearing_to_peer = initial_bearing_deg(my_truck.latitude, my_truck.longitude, peer["latitude"], peer["longitude"])
            peer_is_ahead = angle_diff_deg(my_truck.heading_deg, bearing_to_peer) <= 30.0
            same_heading = angle_diff_deg(my_truck.heading_deg, peer_hdg) <= 35.0
            closing = my_spd > peer["current_speed_kmh"] + 5.0
            if peer_is_ahead and same_heading and (dist_km <= 0.12 or (closing and dist_km <= 0.25)):
                alerts.append(
                    {
                        "alert_type": "following_too_closely",
                        "severity": "Critical" if dist_km <= 0.08 else "Warning",
                        "title": f"Close Following Distance: {peer['truck_code']}",
                        "message": f"{peer['truck_code']} is {peer['distance_m']} m ahead at {peer['current_speed_kmh']} km/h.",
                        "related_truck_ids": [peer_id],
                        "related_node_id": None,
                        "related_edge_id": my_edge_id,
                        "audible_alert": True,
                        "safety_disclaimer": TRAFFIC_SAFETY_DISCLAIMER,
                    }
                )

        # General nearby approaching / crossing warning
        if dist_km <= 0.5 and peer["movement_status"] in ("approaching", "crossing"):
            alerts.append(
                {
                    "alert_type": "nearby_proximity",
                    "severity": "Warning" if dist_km > 0.2 else "Critical",
                    "title": f"Nearby Truck {peer['truck_code']} ({peer['movement_status'].replace('_', ' ')})",
                    "message": f"{peer['truck_code']} is {peer['distance_m']} m away ({peer['current_speed_kmh']} km/h, {peer['direction_cardinal'] or 'unknown dir'}).",
                    "related_truck_ids": [peer_id],
                    "related_node_id": None,
                    "related_edge_id": peer_edge_id,
                    "audible_alert": dist_km <= 0.25,
                    "safety_disclaimer": TRAFFIC_SAFETY_DISCLAIMER,
                }
            )

    # 5. Waiting / queue congestion near target excavator or dump site
    if destination_type == "excavator" and target_exc is not None:
        queued_peers = [
            t for t in all_active_trucks
            if t.id != my_truck.id and t.assigned_excavator_id == target_exc.id
        ]
        if len(queued_peers) >= 2:
            wait_est = estimate_excavator_waiting_time_min(target_exc, len(queued_peers), my_truck.payload_capacity_tonnes)
            alerts.append(
                {
                    "alert_type": "destination_queue",
                    "severity": "Warning" if wait_est["total_waiting_min"] >= 10.0 else "Info",
                    "title": f"Queue at {target_exc.excavator_code}",
                    "message": f"{len(queued_peers)} other truck(s) currently assigned/waiting at {target_exc.location_name} (est. {wait_est['total_waiting_min']} min wait).",
                    "related_truck_ids": [t.id for t in queued_peers],
                    "related_node_id": target_exc.node_id,
                    "related_edge_id": None,
                    "audible_alert": False,
                    "safety_disclaimer": TRAFFIC_SAFETY_DISCLAIMER,
                }
            )
    elif destination_type == "dump_site" and target_dump is not None:
        dump_peers = [
            t for t in all_active_trucks
            if t.id != my_truck.id
            and t.assigned_dump_site_id == target_dump.id
            and t.status in ("Traveling to dump site", "Dumping")
        ]
        if len(dump_peers) >= 2:
            alerts.append(
                {
                    "alert_type": "dump_site_queue",
                    "severity": "Info",
                    "title": f"Traffic at {target_dump.site_code}",
                    "message": f"{len(dump_peers)} other haul truck(s) heading to or dumping at {target_dump.name}.",
                    "related_truck_ids": [t.id for t in dump_peers],
                    "related_node_id": target_dump.node_id,
                    "related_edge_id": None,
                    "audible_alert": False,
                    "safety_disclaimer": TRAFFIC_SAFETY_DISCLAIMER,
                }
            )

    return alerts, reservations_out


def build_driver_awareness_package(
    db: Session,
    my_truck: Truck,
    nearby_radius_km: float = 2.0,
    now: Optional[datetime] = None,
) -> Dict[str, Any]:
    """
    Build the complete Driver Awareness & Real-Time Vehicle Coordination payload
    for a given truck, reusing A*, GPS validation/freshness, and IntersectionReservations.
    """
    now_utc = ensure_utc(now or datetime.now(timezone.utc))
    stale_threshold_sec = get_stale_gps_threshold_sec(db)
    congestion_threshold = _get_congestion_threshold(db)

    my_freshness = evaluate_gps_freshness(my_truck, stale_threshold_sec, now=now_utc)
    my_road_pos = resolve_road_position(db, my_truck.latitude, my_truck.longitude)

    all_nodes = db.query(RoadNode).order_by(RoadNode.id).all()
    nodes_map = {n.id: n for n in all_nodes}
    all_edges = db.query(RoadEdge).order_by(RoadEdge.id).all()
    edge_map = {e.id: e for e in all_edges}

    active_excs = db.query(Excavator).filter(Excavator.is_active == True).order_by(Excavator.excavator_code).all()
    exc_map = {e.id: e for e in active_excs}
    all_excs_map = {e.id: e for e in db.query(Excavator).all()}

    active_dumps = db.query(DumpSite).filter(DumpSite.is_active == True).order_by(DumpSite.site_code).all()
    dump_map = {d.id: d for d in active_dumps}

    target_exc = all_excs_map.get(my_truck.assigned_excavator_id) if my_truck.assigned_excavator_id else None
    target_dump = dump_map.get(my_truck.assigned_dump_site_id) if my_truck.assigned_dump_site_id else None
    assignment = (
        db.query(TruckAssignment)
        .filter(TruckAssignment.truck_id == my_truck.id, TruckAssignment.is_active == True)
        .first()
    )

    # Determine active destination leg (dump site when hauling loaded, else assigned excavator)
    if my_truck.status in ("Traveling to dump site", "Dumping") and target_dump is not None:
        destination_type = "dump_site"
        target_node_id = target_dump.node_id
        destination_name = f"{target_dump.site_code} — {target_dump.name}"
        destination_obj = {
            "type": "dump_site",
            "id": target_dump.id,
            "code": target_dump.site_code,
            "name": target_dump.name,
            "location_name": target_dump.name,
            "latitude": target_dump.latitude,
            "longitude": target_dump.longitude,
            "node_id": target_dump.node_id,
            "material_type": target_dump.material_type,
        }
    elif target_exc is not None:
        destination_type = "excavator"
        target_node_id = target_exc.node_id
        destination_name = f"{target_exc.excavator_code} — {target_exc.location_name}"
        destination_obj = {
            "type": "excavator",
            "id": target_exc.id,
            "code": target_exc.excavator_code,
            "name": target_exc.name,
            "location_name": target_exc.location_name,
            "latitude": target_exc.latitude,
            "longitude": target_exc.longitude,
            "node_id": target_exc.node_id,
            "status": target_exc.status,
        }
    else:
        destination_type = "unassigned"
        target_node_id = None
        destination_name = None
        destination_obj = None

    router = RoadNetworkRouter(db)
    navigation = _build_navigation_payload(
        db=db,
        my_truck=my_truck,
        road_pos=my_road_pos,
        destination_type=destination_type,
        target_node_id=target_node_id,
        destination_name=destination_name,
        router=router,
        all_edges=all_edges,
        congestion_threshold=congestion_threshold,
    )

    my_route_nodes = set((navigation.get("route") or {}).get("node_path") or [])

    all_active_trucks = (
        db.query(Truck)
        .filter(Truck.is_active == True)
        .order_by(Truck.truck_code)
        .all()
    )
    other_trucks = [t for t in all_active_trucks if t.id != my_truck.id]

    nearby_trucks, all_other_trucks = _build_nearby_trucks(
        db=db,
        my_truck=my_truck,
        other_trucks=other_trucks,
        exc_map=all_excs_map,
        my_route_nodes=my_route_nodes,
        my_road_edge_id=my_road_pos.get("current_edge_id"),
        stale_threshold_sec=stale_threshold_sec,
        nearby_radius_km=nearby_radius_km,
        now=now_utc,
    )

    traffic_alerts, my_reservations = _detect_traffic_conflicts(
        db=db,
        my_truck=my_truck,
        my_freshness=my_freshness,
        my_road_pos=my_road_pos,
        navigation=navigation,
        nearby_trucks=all_other_trucks,
        all_edges=all_edges,
        nodes_map=nodes_map,
        destination_type=destination_type,
        target_exc=target_exc,
        target_dump=target_dump,
        all_active_trucks=all_active_trucks,
        congestion_threshold=congestion_threshold,
        now=now_utc,
    )

    cur_edge = edge_map.get(my_road_pos["current_edge_id"]) if my_road_pos.get("current_edge_id") else None

    return {
        "my_truck": {
            "id": my_truck.id,
            "truck_code": my_truck.truck_code,
            "name": my_truck.name,
            "status": my_truck.status,
            "payload_capacity_tonnes": my_truck.payload_capacity_tonnes,
            "current_location": my_truck.current_location,
            "latitude": my_truck.latitude,
            "longitude": my_truck.longitude,
            "current_speed_kmh": round(float(my_truck.current_speed_kmh or 0.0), 1),
            "heading_deg": my_truck.heading_deg,
            "direction_cardinal": cardinal_direction(my_truck.heading_deg),
            "current_node_id": my_truck.current_node_id,
            "data_origin": my_truck.data_origin,
            "location_source": my_truck.location_source,
            "last_gps_at": my_truck.last_gps_at,
            "last_updated": my_truck.last_updated,
            "is_stale": my_freshness["is_stale"],
            "is_live_gps": my_freshness["is_live_gps"],
            "position_age_sec": my_freshness["position_age_sec"],
            "freshness_status": my_freshness["freshness_status"],
            "gps_warning": my_freshness["gps_warning"],
            "road_position": my_road_pos,
            "current_road_condition": (
                {
                    "edge_id": cur_edge.id,
                    "edge_code": cur_edge.edge_code,
                    "name": cur_edge.name,
                    "congestion_level": cur_edge.congestion_level,
                    "road_condition": cur_edge.road_condition,
                    "current_speed_kmh": cur_edge.current_speed_kmh,
                    "max_speed_kmh": cur_edge.max_speed_kmh,
                    "is_available": cur_edge.is_available,
                    "is_restricted": cur_edge.is_restricted,
                }
                if cur_edge
                else None
            ),
        },
        "destination": destination_obj,
        "target_excavator": (
            {
                "id": target_exc.id,
                "excavator_code": target_exc.excavator_code,
                "name": target_exc.name,
                "location_name": target_exc.location_name,
                "latitude": target_exc.latitude,
                "longitude": target_exc.longitude,
                "node_id": target_exc.node_id,
                "status": target_exc.status,
            }
            if target_exc
            else None
        ),
        "target_dump_site": (
            {
                "id": target_dump.id,
                "site_code": target_dump.site_code,
                "name": target_dump.name,
                "material_type": target_dump.material_type,
                "latitude": target_dump.latitude,
                "longitude": target_dump.longitude,
                "node_id": target_dump.node_id,
            }
            if target_dump
            else None
        ),
        "assignment": (
            {
                "optimization_run_id": assignment.optimization_run_id,
                "estimated_travel_min": assignment.estimated_travel_min,
                "estimated_waiting_min": assignment.estimated_waiting_min,
                "estimated_fuel_liters": assignment.estimated_fuel_liters,
                "assigned_at": assignment.assigned_at,
            }
            if assignment
            else None
        ),
        "route": navigation["route"],
        "navigation": navigation,
        "nearby_trucks": nearby_trucks,
        "other_trucks": all_other_trucks,
        "traffic_alerts": traffic_alerts,
        "intersection_reservations": my_reservations,
        "map_context": {
            "nodes": [
                {
                    "id": n.id,
                    "node_code": n.node_code,
                    "name": n.name,
                    "node_type": n.node_type,
                    "latitude": n.latitude,
                    "longitude": n.longitude,
                    "is_intersection": n.is_intersection,
                }
                for n in all_nodes
            ],
            "edges": [
                {
                    "id": e.id,
                    "edge_code": e.edge_code,
                    "name": e.name,
                    "from_node_id": e.from_node_id,
                    "to_node_id": e.to_node_id,
                    "distance_km": e.distance_km,
                    "current_speed_kmh": e.current_speed_kmh,
                    "max_speed_kmh": e.max_speed_kmh,
                    "congestion_level": e.congestion_level,
                    "road_condition": e.road_condition,
                    "is_available": e.is_available,
                    "is_restricted": e.is_restricted,
                    "is_bidirectional": e.is_bidirectional,
                }
                for e in all_edges
            ],
            "excavators": [
                {
                    "id": e.id,
                    "excavator_code": e.excavator_code,
                    "name": e.name,
                    "location_name": e.location_name,
                    "latitude": e.latitude,
                    "longitude": e.longitude,
                    "status": e.status,
                    "is_available": e.is_available,
                    "max_queue_capacity": e.max_queue_capacity,
                    "assigned_truck_count": sum(1 for t in all_active_trucks if t.assigned_excavator_id == e.id),
                }
                for e in active_excs
            ],
            "dump_sites": [
                {
                    "id": d.id,
                    "site_code": d.site_code,
                    "name": d.name,
                    "material_type": d.material_type,
                    "latitude": d.latitude,
                    "longitude": d.longitude,
                    "node_id": d.node_id,
                }
                for d in active_dumps
            ],
        },
        "safety_disclaimer": TRAFFIC_SAFETY_DISCLAIMER,
    }


def refresh_truck_active_route(
    db: Session,
    truck: Truck,
    router: Optional[RoadNetworkRouter] = None,
) -> Optional[Dict[str, Any]]:
    """
    Recalculate and persist a truck's A* route & intersection reservations for its
    current destination (dump site when hauling loaded, else assigned excavator).
    Clears cached route if the destination is gone or now unreachable.
    """
    router = router or RoadNetworkRouter(db)
    target_node_id: Optional[int] = None
    dest_code: Optional[str] = None
    dest_loc: Optional[str] = None

    if truck.status in ("Traveling to dump site", "Dumping") and truck.assigned_dump_site_id:
        ds = db.query(DumpSite).filter(DumpSite.id == truck.assigned_dump_site_id).first()
        if ds:
            target_node_id = ds.node_id
            dest_code = ds.site_code
            dest_loc = ds.name
    elif truck.assigned_excavator_id:
        exc = db.query(Excavator).filter(Excavator.id == truck.assigned_excavator_id).first()
        if exc:
            target_node_id = exc.node_id
            dest_code = exc.excavator_code
            dest_loc = exc.location_name

    if not target_node_id or not truck.current_node_id or len(router.nodes) == 0:
        truck.current_route_json = None
        return None

    route_res = router.find_shortest_path(truck.current_node_id, target_node_id)
    if not route_res["reachable"]:
        truck.current_route_json = None
        return {"reachable": False, "route": route_res, "dest_code": dest_code, "dest_loc": dest_loc}

    truck.current_route_json = json.dumps(route_res)
    db.add(
        RouteHistory(
            truck_id=truck.id,
            from_node_id=truck.current_node_id,
            to_node_id=target_node_id,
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
    return {"reachable": True, "route": route_res, "dest_code": dest_code, "dest_loc": dest_loc}

