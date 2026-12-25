import heapq
import math
from typing import Dict, List, Optional, Tuple
import networkx as nx
from sqlalchemy.orm import Session

from app.models.road_network import RoadEdge, RoadNode


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in kilometers between two lat/lon points."""
    r = 6371.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))


BPR_ALPHA = 0.15
BPR_BETA = 4.0


def edge_capacity_trucks(edge: RoadEdge, grade_pct: float = 0.0) -> float:
    if edge.max_speed_kmh <= 40.0 or abs(grade_pct) >= 5.0:
        return 2.0
    return 4.0


class RoadNetworkRouter:
    def __init__(
        self,
        db: Session,
        loaded: bool = False,
        projected_edge_flows: Optional[Dict[int, int]] = None,
    ):
        self.db = db
        self.loaded = loaded
        self.projected_edge_flows: Dict[int, int] = projected_edge_flows or {}
        self.nodes: Dict[int, RoadNode] = {
            n.id: n for n in db.query(RoadNode).all()
        }
        self.edges: List[RoadEdge] = db.query(RoadEdge).all()
        self.graph = self._build_graph()
        self.max_network_speed_kmh = max(
            (e.max_speed_kmh for e in self.edges if e.is_available and not e.is_restricted),
            default=50.0,
        )

    def _grade_factors(self, from_node_id: int, to_node_id: int, distance_km: float) -> Tuple[float, float, float]:
        n_from = self.nodes.get(from_node_id)
        n_to = self.nodes.get(to_node_id)
        if not n_from or not n_to or distance_km <= 0.0:
            return 0.0, 1.0, 1.0
        elev_diff_m = float(n_to.elevation_m or 0.0) - float(n_from.elevation_m or 0.0)
        grade = max(-0.20, min(0.20, elev_diff_m / max(distance_km * 1000.0, 1.0)))
        if grade > 0.0:
            if self.loaded:
                speed_mult = max(0.30, 1.0 - grade * 5.0)
                fuel_mult = 1.0 + grade * 22.0
            else:
                speed_mult = max(0.55, 1.0 - grade * 2.2)
                fuel_mult = 1.0 + grade * 10.0
        elif grade < 0.0:
            if self.loaded:
                speed_mult = 0.88 if grade < -0.08 else 1.0
                fuel_mult = max(0.35, 1.0 + grade * 4.5)
            else:
                speed_mult = 1.0
                fuel_mult = max(0.45, 1.0 + grade * 3.5)
        else:
            speed_mult = 1.0
            fuel_mult = 1.0
        return round(grade * 100.0, 2), round(speed_mult, 4), round(fuel_mult, 4)

    def _edge_cost_minutes(
        self, edge: RoadEdge, from_node_id: int, to_node_id: int
    ) -> Tuple[float, float, float, float, float]:
        grade_pct, speed_mult, fuel_mult = self._grade_factors(from_node_id, to_node_id, edge.distance_km)
        effective_speed = max(5.0, min(edge.current_speed_kmh, edge.max_speed_kmh) * speed_mult)
        congestion_multiplier = 1.0 + (edge.congestion_level * 1.5)
        condition_multiplier = max(1.0, edge.condition_factor)
        base_travel_min = (edge.distance_km / effective_speed) * 60.0
        effective_travel_min = base_travel_min * congestion_multiplier * condition_multiplier
        v_e = self.projected_edge_flows.get(edge.id, 0)
        if v_e > 1:
            c_e = edge_capacity_trucks(edge, grade_pct)
            bpr_mult = 1.0 + BPR_ALPHA * ((v_e / c_e) ** BPR_BETA)
            effective_travel_min *= bpr_mult
        congestion_penalty_min = effective_travel_min - base_travel_min
        return effective_travel_min, base_travel_min, congestion_penalty_min, grade_pct, fuel_mult

    def _build_graph(self) -> nx.DiGraph:
        g = nx.DiGraph()
        for node_id, node in self.nodes.items():
            g.add_node(node_id, lat=node.latitude, lon=node.longitude, name=node.name)

        for edge in self.edges:
            if not edge.is_available or edge.is_restricted:
                continue
            cost_min, base_min, cong_pen, grade_pct, fuel_mult = self._edge_cost_minutes(
                edge, edge.from_node_id, edge.to_node_id
            )
            g.add_edge(
                edge.from_node_id,
                edge.to_node_id,
                edge_id=edge.id,
                edge_code=edge.edge_code,
                distance_km=edge.distance_km,
                weight=cost_min,
                base_travel_min=base_min,
                congestion_penalty_min=cong_pen,
                congestion_level=edge.congestion_level,
                grade_pct=grade_pct,
                fuel_grade_multiplier=fuel_mult,
            )
            if edge.is_bidirectional:
                rev_cost, rev_base, rev_cong, rev_grade, rev_fuel = self._edge_cost_minutes(
                    edge, edge.to_node_id, edge.from_node_id
                )
                g.add_edge(
                    edge.to_node_id,
                    edge.from_node_id,
                    edge_id=edge.id,
                    edge_code=edge.edge_code,
                    distance_km=edge.distance_km,
                    weight=rev_cost,
                    base_travel_min=rev_base,
                    congestion_penalty_min=rev_cong,
                    congestion_level=edge.congestion_level,
                    grade_pct=rev_grade,
                    fuel_grade_multiplier=rev_fuel,
                )
        return g

    def _heuristic_min(self, node_a: int, node_b: int) -> float:
        """Admissible A* heuristic: straight-line distance / max permitted speed across network."""
        na = self.nodes.get(node_a)
        nb = self.nodes.get(node_b)
        if not na or not nb:
            return 0.0
        dist_km = haversine_km(na.latitude, na.longitude, nb.latitude, nb.longitude)
        return (dist_km / max(self.max_network_speed_kmh, 1.0)) * 60.0

    def find_shortest_path(self, start_node_id: int, end_node_id: int) -> dict:
        if start_node_id not in self.nodes or end_node_id not in self.nodes:
            return {
                "reachable": False,
                "node_path": [],
                "edge_path": [],
                "total_distance_km": 0.0,
                "estimated_travel_min": 0.0,
                "congestion_penalty_min": 0.0,
                "reason": "Start or destination node does not exist in the road network.",
            }

        if start_node_id == end_node_id:
            return {
                "reachable": True,
                "node_path": [start_node_id],
                "edge_path": [],
                "total_distance_km": 0.0,
                "estimated_travel_min": 0.0,
                "congestion_penalty_min": 0.0,
                "reason": "Origin and destination are at the same node.",
            }

        # Explicit A* implementation using heapq for full transparency and admissibility
        open_heap: List[Tuple[float, int]] = [(self._heuristic_min(start_node_id, end_node_id), start_node_id)]
        came_from: Dict[int, int] = {}
        g_score: Dict[int, float] = {start_node_id: 0.0}
        closed_set = set()

        while open_heap:
            _, current = heapq.heappop(open_heap)
            if current == end_node_id:
                node_path = [current]
                while current in came_from:
                    current = came_from[current]
                    node_path.append(current)
                node_path.reverse()

                edge_path = []
                total_dist = 0.0
                total_time = 0.0
                total_cong_pen = 0.0
                weighted_fuel_mult = 0.0
                weighted_grade = 0.0
                for u, v in zip(node_path[:-1], node_path[1:]):
                    edata = self.graph[u][v]
                    edge_path.append(edata["edge_id"])
                    total_dist += edata["distance_km"]
                    total_time += edata["weight"]
                    total_cong_pen += edata["congestion_penalty_min"]
                    weighted_fuel_mult += edata.get("fuel_grade_multiplier", 1.0) * edata["weight"]
                    weighted_grade += edata.get("grade_pct", 0.0) * edata["distance_km"]

                avg_fuel_mult = (weighted_fuel_mult / total_time) if total_time > 0 else 1.0
                avg_grade_pct = (weighted_grade / total_dist) if total_dist > 0 else 0.0

                return {
                    "reachable": True,
                    "node_path": node_path,
                    "edge_path": edge_path,
                    "total_distance_km": round(total_dist, 4),
                    "estimated_travel_min": round(total_time, 3),
                    "congestion_penalty_min": round(total_cong_pen, 3),
                    "avg_grade_pct": round(avg_grade_pct, 2),
                    "fuel_grade_multiplier": round(avg_fuel_mult, 4),
                    "reason": "Feasible A* grade- and congestion-aware route found.",
                }

            if current in closed_set:
                continue
            closed_set.add(current)

            for neighbor in self.graph.successors(current):
                if neighbor in closed_set:
                    continue
                edge_weight = self.graph[current][neighbor]["weight"]
                tentative_g = g_score[current] + edge_weight
                if tentative_g < g_score.get(neighbor, float("inf")):
                    came_from[neighbor] = current
                    g_score[neighbor] = tentative_g
                    f_score = tentative_g + self._heuristic_min(neighbor, end_node_id)
                    heapq.heappush(open_heap, (f_score, neighbor))

        return {
            "reachable": False,
            "node_path": [],
            "edge_path": [],
            "total_distance_km": 0.0,
            "estimated_travel_min": 0.0,
            "congestion_penalty_min": 0.0,
            "reason": "No feasible route exists (road closed, restricted, or disconnected).",
        }
