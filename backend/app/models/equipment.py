from datetime import datetime, timezone
from sqlalchemy import Boolean, Column, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy.orm import relationship
from app.core.database import Base


def utcnow():
    return datetime.now(timezone.utc)


TRUCK_STATUSES = [
    "Available",
    "Assigned",
    "Traveling to excavator",
    "Loading",
    "Traveling to dump site",
    "Dumping",
    "Idle",
    "Under maintenance",
    "Breakdown",
    "Offline",
]

EXCAVATOR_STATUSES = [
    "Operational",
    "Busy",
    "Idle",
    "Under maintenance",
    "Breakdown",
    "Offline",
]


class DumpSite(Base):
    __tablename__ = "dump_sites"

    id = Column(Integer, primary_key=True, index=True)
    site_code = Column(String(40), unique=True, nullable=False, index=True)
    name = Column(String(120), nullable=False)
    material_type = Column(String(80), default="Ore", nullable=False)
    latitude = Column(Float, nullable=False)
    longitude = Column(Float, nullable=False)
    node_id = Column(Integer, ForeignKey("road_nodes.id"), nullable=True)
    capacity_tonnes_per_hour = Column(Float, default=1500.0, nullable=False)
    target_grade_min = Column(Float, nullable=True)
    target_grade_max = Column(Float, nullable=True)
    is_active = Column(Boolean, default=True, nullable=False)
    data_origin = Column(String(30), default="manual", nullable=False)  # live, imported, manual, demonstration
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)


class Excavator(Base):
    __tablename__ = "excavators"

    id = Column(Integer, primary_key=True, index=True)
    excavator_code = Column(String(40), unique=True, nullable=False, index=True)
    name = Column(String(120), nullable=False)
    loading_capacity_tonnes = Column(Float, nullable=False)  # bucket/pass or max truck payload compatibility
    loading_rate_tonnes_per_min = Column(Float, nullable=False)
    latitude = Column(Float, nullable=False)
    longitude = Column(Float, nullable=False)
    location_name = Column(String(120), nullable=False)
    node_id = Column(Integer, ForeignKey("road_nodes.id"), nullable=True)
    status = Column(String(40), default="Operational", nullable=False, index=True)
    is_available = Column(Boolean, default=True, nullable=False)
    is_active = Column(Boolean, default=True, nullable=False)
    max_queue_capacity = Column(Integer, default=5, nullable=False)
    material_type = Column(String(20), default="ORE", nullable=False)
    ore_grade_pct = Column(Float, nullable=True)
    data_origin = Column(String(30), default="manual", nullable=False)
    last_updated = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)

    assigned_trucks = relationship("Truck", back_populates="assigned_excavator")


class Truck(Base):
    __tablename__ = "trucks"

    id = Column(Integer, primary_key=True, index=True)
    truck_code = Column(String(40), unique=True, nullable=False, index=True)
    name = Column(String(120), nullable=False)
    payload_capacity_tonnes = Column(Float, nullable=False)
    max_speed_kmh = Column(Float, nullable=False)
    current_speed_kmh = Column(Float, default=0.0, nullable=False)
    heading_deg = Column(Float, nullable=True)
    latitude = Column(Float, nullable=False)
    longitude = Column(Float, nullable=False)
    current_location = Column(String(120), default="Dispatch Yard", nullable=False)
    current_node_id = Column(Integer, ForeignKey("road_nodes.id"), nullable=True)
    assigned_excavator_id = Column(Integer, ForeignKey("excavators.id"), nullable=True, index=True)
    assigned_dump_site_id = Column(Integer, ForeignKey("dump_sites.id"), nullable=True)
    status = Column(String(40), default="Available", nullable=False, index=True)
    fuel_consumption_rate_lph = Column(Float, default=45.0, nullable=False)  # base L/hour
    fuel_rate_loaded_lph = Column(Float, default=62.0, nullable=False)
    fuel_rate_empty_lph = Column(Float, default=38.0, nullable=False)
    fuel_rate_idle_lph = Column(Float, default=12.0, nullable=False)
    estimated_fuel_level_pct = Column(Float, nullable=True)
    current_route_json = Column(Text, nullable=True)
    is_active = Column(Boolean, default=True, nullable=False)
    data_origin = Column(String(30), default="manual", nullable=False)
    location_source = Column(String(60), default="manual_entry", nullable=False)
    last_gps_at = Column(DateTime(timezone=True), nullable=True)
    last_updated = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)

    assigned_excavator = relationship("Excavator", back_populates="assigned_trucks")
    assigned_dump_site = relationship("DumpSite")
    positions = relationship("TruckPosition", back_populates="truck", cascade="all, delete-orphan")


class TruckPosition(Base):
    __tablename__ = "truck_positions"

    id = Column(Integer, primary_key=True, index=True)
    truck_id = Column(Integer, ForeignKey("trucks.id", ondelete="CASCADE"), nullable=False, index=True)
    latitude = Column(Float, nullable=False)
    longitude = Column(Float, nullable=False)
    speed_kmh = Column(Float, default=0.0, nullable=False)
    heading_deg = Column(Float, nullable=True)
    source = Column(String(60), default="manual_entry", nullable=False)
    data_origin = Column(String(30), default="manual", nullable=False)
    recorded_at = Column(DateTime(timezone=True), default=utcnow, nullable=False, index=True)

    truck = relationship("Truck", back_populates="positions")


class EquipmentStatusHistory(Base):
    __tablename__ = "equipment_status_history"

    id = Column(Integer, primary_key=True, index=True)
    equipment_type = Column(String(20), nullable=False, index=True)  # truck, excavator
    equipment_id = Column(Integer, nullable=False, index=True)
    previous_status = Column(String(40), nullable=True)
    new_status = Column(String(40), nullable=False)
    reason = Column(String(255), nullable=True)
    changed_by = Column(String(80), nullable=True)
    changed_at = Column(DateTime(timezone=True), default=utcnow, nullable=False, index=True)
