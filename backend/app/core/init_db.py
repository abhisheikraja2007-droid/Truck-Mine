from sqlalchemy.orm import Session
from app.core.config import get_settings
from app.core.security import (
    ROLE_ADMINISTRATOR,
    ROLE_DISPATCHER,
    ROLE_DRIVER,
    ROLE_FLEET_MANAGER,
    ROLE_VIEWER,
    hash_password,
)
from app.models.optimization import OptimizationParameters
from app.models.telemetry import DataSourceConnection
from app.models.user import Role, User

settings = get_settings()

DEFAULT_ROLES = [
    {
        "name": ROLE_ADMINISTRATOR,
        "description": "Full system administration: users, equipment, weights, connectors, and settings.",
        "permissions": ["*"],
    },
    {
        "name": ROLE_FLEET_MANAGER,
        "description": "Manage fleet operations, run optimizations, approve reallocations, view analytics.",
        "permissions": ["fleet:read", "optimization:run", "reallocation:approve", "analytics:read", "reports:export"],
    },
    {
        "name": ROLE_DISPATCHER,
        "description": "Monitor fleet, view alerts, approve permitted dispatch changes, record events.",
        "permissions": ["fleet:read", "events:write", "reallocation:approve", "routes:read"],
    },
    {
        "name": ROLE_VIEWER,
        "description": "Read-only access to fleet dashboards and reports.",
        "permissions": ["fleet:read", "analytics:read", "reports:read"],
    },
    {
        "name": ROLE_DRIVER,
        "description": "Truck driver access: view own assigned excavator, route, and peer truck locations.",
        "permissions": ["driver:read"],
    },
]


def init_db_defaults(db: Session) -> None:
    """Seed required roles, initial admin/operator accounts, default optimization parameters, and connector stubs."""
    role_map = {}
    for role_def in DEFAULT_ROLES:
        role = db.query(Role).filter(Role.name == role_def["name"]).first()
        if not role:
            role = Role(**role_def)
            db.add(role)
            db.flush()
        role_map[role_def["name"]] = role

    # Seed default users if none exist (clearly for initial setup; password should be changed in production)
    default_users = [
        ("admin", "admin@mining-fleet.local", "System Administrator", settings.SEED_ADMIN_PASSWORD, ROLE_ADMINISTRATOR),
        ("manager", "manager@mining-fleet.local", "Fleet Operations Manager", settings.SEED_MANAGER_PASSWORD, ROLE_FLEET_MANAGER),
        ("dispatcher", "dispatcher@mining-fleet.local", "Shift Dispatcher", settings.SEED_DISPATCHER_PASSWORD, ROLE_DISPATCHER),
        ("viewer", "viewer@mining-fleet.local", "Operations Viewer", settings.SEED_VIEWER_PASSWORD, ROLE_VIEWER),
    ]
    for username, email, full_name, pwd, role_name in default_users:
        if pwd and not db.query(User).filter(User.username == username).first():
            db.add(
                User(
                    username=username,
                    email=email,
                    full_name=full_name,
                    hashed_password=hash_password(pwd),
                    role_id=role_map[role_name].id,
                    is_active=True,
                )
            )

    # Seed initial optimization parameters (marked as starting baseline, not site-validated)
    if not db.query(OptimizationParameters).first():
        db.add(
            OptimizationParameters(
                version=1,
                name="Initial Starting Defaults (Not Site-Validated)",
                alpha_travel_time=settings.DEFAULT_ALPHA_TRAVEL,
                beta_waiting_time=settings.DEFAULT_BETA_WAITING,
                gamma_fuel=settings.DEFAULT_GAMMA_FUEL,
                lambda_reassignment=settings.DEFAULT_LAMBDA_REASSIGN,
                mu_congestion=settings.DEFAULT_MU_CONGESTION,
                max_acceptable_waiting_min=15.0,
                optimization_timeout_sec=settings.OPTIMIZATION_TIMEOUT_SECONDS,
                reallocation_expansion_limit=5,
                congestion_threshold=0.75,
                event_cooldown_sec=30,
                stale_gps_threshold_sec=settings.GPS_STALE_THRESHOLD_SECONDS,
                is_active=True,
                is_default_baseline=True,
                approved_by="system_default",
                notes="Initial configurable starting weights. Calibrate using historical mine operating data before live deployment.",
            )
        )

    # Seed unconfigured external connector interfaces
    connectors = [
        {
            "name": "Primary Mine GPS Telemetry Feed",
            "connector_type": "gps_feed",
            "status": "Not connected — awaiting configuration.",
            "is_configured": False,
            "config_schema_json": {
                "required_fields": ["endpoint_url", "auth_token_env_var", "polling_interval_sec", "coordinate_system"],
                "notes": "Connects to external vehicle GPS gateway. Never claims live telemetry until configured and tested.",
            },
        },
        {
            "name": "External Fleet Management System (FMS) Connector",
            "connector_type": "fms_connector",
            "status": "Not connected — awaiting configuration.",
            "is_configured": False,
            "config_schema_json": {
                "required_fields": ["endpoint_url", "api_key_env_var", "site_id"],
                "notes": "Read-only / recommendation-sync interface. Dispatch execution always requires human approval.",
            },
        },
    ]
    for conn in connectors:
        if not db.query(DataSourceConnection).filter(DataSourceConnection.name == conn["name"]).first():
            db.add(DataSourceConnection(**conn))

    db.commit()
