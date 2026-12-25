from typing import List, Optional, Tuple
from app.models.equipment import Excavator, Truck


def estimate_cycle_fuel_liters(
    truck: Truck,
    travel_to_excavator_min: float,
    waiting_min: float,
    loading_min: float,
    haul_to_dump_min: float = 0.0,
    empty_grade_fuel_multiplier: float = 1.0,
    loaded_grade_fuel_multiplier: float = 1.0,
) -> dict:
    empty_fuel = truck.fuel_rate_empty_lph * (travel_to_excavator_min / 60.0) * max(0.35, empty_grade_fuel_multiplier)
    idle_fuel = truck.fuel_rate_idle_lph * (waiting_min / 60.0)
    loading_fuel = truck.fuel_consumption_rate_lph * (loading_min / 60.0)
    loaded_fuel = truck.fuel_rate_loaded_lph * (haul_to_dump_min / 60.0) * max(0.35, loaded_grade_fuel_multiplier)
    total = empty_fuel + idle_fuel + loading_fuel + loaded_fuel

    return {
        "total_estimated_liters": round(total, 3),
        "empty_travel_liters": round(empty_fuel, 3),
        "idling_liters": round(idle_fuel, 3),
        "loading_liters": round(loading_fuel, 3),
        "loaded_travel_liters": round(loaded_fuel, 3),
        "is_estimated": True,
        "label": "Estimated (model-based)",
    }


def estimate_excavator_waiting_time_min(
    excavator: Excavator,
    current_queue_count: int,
    avg_truck_payload_tonnes: float = 100.0,
    intersection_delay_min: float = 0.0,
) -> dict:
    """
    Estimate queue waiting time and loading duration at an excavator.
    """
    loading_rate = max(excavator.loading_rate_tonnes_per_min, 1.0)
    loading_time_per_truck_min = avg_truck_payload_tonnes / loading_rate
    queue_waiting_min = current_queue_count * loading_time_per_truck_min
    total_waiting_min = queue_waiting_min + intersection_delay_min

    return {
        "queue_waiting_min": round(queue_waiting_min, 2),
        "loading_duration_min": round(loading_time_per_truck_min, 2),
        "intersection_delay_min": round(intersection_delay_min, 2),
        "total_waiting_min": round(total_waiting_min, 2),
        "is_estimated": True,
    }


def estimate_lookahead_waiting_time_min(
    excavator: Excavator,
    incoming_arrivals: List[Tuple[float, float]],
    candidate_eta_min: float,
    candidate_payload_tonnes: float = 100.0,
    horizon_min: float = 30.0,
    intersection_delay_min: float = 0.0,
) -> dict:
    loading_rate = max(excavator.loading_rate_tonnes_per_min, 1.0)
    candidate_service_min = candidate_payload_tonnes / loading_rate
    relevant = sorted(
        (max(0.0, eta), payload)
        for eta, payload in incoming_arrivals
        if 0.0 <= eta <= horizon_min and eta <= candidate_eta_min
    )
    finish_time = 0.0
    for arrival_t, payload_t in relevant:
        service_m = payload_t / loading_rate
        finish_time = max(finish_time, arrival_t) + service_m
    projected_wait = max(0.0, finish_time - max(0.0, candidate_eta_min))
    total_waiting_min = projected_wait + intersection_delay_min
    return {
        "queue_waiting_min": round(projected_wait, 2),
        "loading_duration_min": round(candidate_service_min, 2),
        "intersection_delay_min": round(intersection_delay_min, 2),
        "total_waiting_min": round(total_waiting_min, 2),
        "is_estimated": True,
    }
