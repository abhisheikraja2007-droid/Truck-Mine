from functools import lru_cache
from typing import List
from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    APP_NAME: str = "Stability-Aware Intelligent Mining Fleet Management System"
    APP_ENV: str = "development"
    DEBUG: bool = False
    SECRET_KEY: str = "dev-secret-key-change-in-production-32chars-minimum"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 480
    ALGORITHM: str = "HS256"

    # Default to SQLite for zero-config local dev/testing; override with PostgreSQL URL in .env / Docker
    DATABASE_URL: str = "sqlite:///./mining_fleet.db"

    CORS_ORIGINS: str = "http://localhost:5173,http://localhost:3000,http://127.0.0.1:5173"

    OPTIMIZATION_TIMEOUT_SECONDS: int = 15
    DEFAULT_ALPHA_TRAVEL: float = 0.25
    DEFAULT_BETA_WAITING: float = 0.25
    DEFAULT_GAMMA_FUEL: float = 0.15
    DEFAULT_LAMBDA_REASSIGN: float = 0.20
    DEFAULT_MU_CONGESTION: float = 0.15

    GPS_STALE_THRESHOLD_SECONDS: int = 120
    ROAD_SNAP_MAX_DISTANCE_KM: float = 0.5

    RATE_LIMIT_REQUESTS_PER_MINUTE: int = 120

    SEED_ADMIN_PASSWORD: str = ""
    SEED_MANAGER_PASSWORD: str = ""
    SEED_DISPATCHER_PASSWORD: str = ""
    SEED_VIEWER_PASSWORD: str = ""
    SEED_DRIVER_PASSWORD: str = ""

    model_config = SettingsConfigDict(env_file=(".env", "../.env"), env_file_encoding="utf-8", extra="ignore")

    @field_validator("DATABASE_URL", mode="before")
    @classmethod
    def normalize_database_url(cls, value: str) -> str:
        if isinstance(value, str):
            if value.startswith("postgres://"):
                return "postgresql+psycopg://" + value[len("postgres://"):]
            if value.startswith("postgresql://"):
                return "postgresql+psycopg://" + value[len("postgresql://"):]
        return value

    @property
    def cors_origins_list(self) -> List[str]:
        return [origin.strip() for origin in self.CORS_ORIGINS.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
