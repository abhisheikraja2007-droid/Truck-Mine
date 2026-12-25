from datetime import datetime, timedelta, timezone
from typing import List, Optional
from sqlalchemy.orm import Session

from app.models.road_network import IntersectionReservation, RoadNode

INTERSECTION_CLEARANCE_SEC = 20
INTERSECTION_SAFETY_DISCLAIMER = (
    "Mathematical reservation scheduling is a decision-support estimate only and never constitutes "
    "proof of real-world physical safety. Site-specific traffic rules and operator/safety interlocks always govern."
)


def schedule_intersection_reservations(
    db: Session,
    truck_id: int,
    node_path: List[int],
    edge_path: List[int],
    segment_travel_minutes: List[float],
    departure_time: Optional[datetime] = None,
) -> List[IntersectionReservation]:
    """
    Reserve passage windows at intersection nodes along a truck's planned route.
    Detects conflicting overlapping reservations and applies a waiting delay when needed.
    """
    if not node_path:
        return []

    now = departure_time or datetime.now(timezone.utc)
    elapsed_min = 0.0
    created_reservations: List[IntersectionReservation] = []

    db.query(IntersectionReservation).filter(
        IntersectionReservation.truck_id == truck_id,
        IntersectionReservation.status.in_(["Reserved", "Active", "Conflict_Delayed"]),
    ).update({"status": "Cancelled"}, synchronize_session=False)

    intersection_nodes = {
        n.id: n for n in db.query(RoadNode).filter(RoadNode.id.in_(node_path), RoadNode.is_intersection == True).all()
    }

    for idx, node_id in enumerate(node_path):
        if idx > 0 and idx - 1 < len(segment_travel_minutes):
            elapsed_min += segment_travel_minutes[idx - 1]

        if node_id not in intersection_nodes:
            continue

        est_arrival = now + timedelta(minutes=elapsed_min)
        window_end = est_arrival + timedelta(seconds=INTERSECTION_CLEARANCE_SEC)

        approach_edge = edge_path[idx - 1] if idx > 0 and idx - 1 < len(edge_path) else None
        exit_edge = edge_path[idx] if idx < len(edge_path) else None
        direction = f"edge_{approach_edge or 'start'}->edge_{exit_edge or 'end'}"

        # Check for conflicting reservations at the same intersection node
        existing = (
            db.query(IntersectionReservation)
            .filter(
                IntersectionReservation.node_id == node_id,
                IntersectionReservation.truck_id != truck_id,
                IntersectionReservation.status.in_(["Reserved", "Active"]),
                IntersectionReservation.reserved_until > est_arrival,
                IntersectionReservation.estimated_arrival < window_end,
            )
            .order_by(IntersectionReservation.reserved_until.asc())
            .all()
        )

        delay_sec = 0.0
        status = "Reserved"
        if existing:
            # Delay until after the latest conflicting reservation clears
            latest_clear = max(r.reserved_until for r in existing)
            if latest_clear.tzinfo is None:
                latest_clear = latest_clear.replace(tzinfo=timezone.utc)
            if est_arrival.tzinfo is None:
                est_arrival = est_arrival.replace(tzinfo=timezone.utc)
            if latest_clear > est_arrival:
                delay_sec = round((latest_clear - est_arrival).total_seconds(), 1)
                est_arrival = latest_clear
                window_end = est_arrival + timedelta(seconds=INTERSECTION_CLEARANCE_SEC)
                elapsed_min += delay_sec / 60.0
                status = "Conflict_Delayed"

        res = IntersectionReservation(
            node_id=node_id,
            truck_id=truck_id,
            approach_edge_id=approach_edge,
            exit_edge_id=exit_edge,
            movement_direction=direction,
            estimated_arrival=est_arrival,
            reserved_until=window_end,
            waiting_delay_sec=delay_sec,
            status=status,
        )
        db.add(res)
        created_reservations.append(res)

    db.commit()
    for r in created_reservations:
        db.refresh(r)
    return created_reservations
