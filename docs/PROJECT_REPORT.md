# SA-IMFMS Project Report

## 1. Executive Summary

The Stability-Aware Intelligent Mining Fleet Management System (SA-IMFMS) is a full-stack decision-support platform for open-pit haul operations. It combines truck-to-excavator allocation, disruption-aware minimum-churn reallocation, congestion-aware routing, intersection coordination, driver awareness, real-time fleet events, reporting, and a labeled demonstration simulator.

The system is not presented to users as an autonomous collision-avoidance or vehicle-control system. It provides dispatch recommendations and live operational awareness. Authorization, audit trails, and human approval boundaries remain visible in the workflow.

## 2. System Purpose

The platform addresses five operational problems:

1. Assigning haul trucks to compatible excavators efficiently.
2. Reallocating only the necessary affected fleet after disruptions.
3. Preserving stable assignments when they remain operationally valid.
4. Providing drivers with routes, assignments, nearby-truck awareness, and alerts.
5. Keeping live, imported, manual, and demonstration records clearly separated.

## 3. Technology Stack

### Backend

- Python 3.12+
- FastAPI
- Pydantic v2
- SQLAlchemy 2
- Alembic
- SQLite for zero-config local development
- PostgreSQL for production/deployment
- Google OR-Tools
- NetworkX
- JWT authentication and bcrypt password hashing
- ReportLab for PDF reports
- WebSockets for real-time events

### Frontend

- React 18
- TypeScript
- Vite
- Tailwind CSS
- React Router
- Leaflet and OpenStreetMap
- Recharts
- Lucide React
- Vitest and React Testing Library

## 4. High-Level Architecture

```mermaid
flowchart LR
    UI[Role-Based React UI] --> API[FastAPI Routers]
    API --> AUTH[JWT and RBAC]
    API --> MODELS[SQLAlchemy Models]
    API --> SERVICES[Optimization and Operations Services]
    SERVICES --> DB[(SQLite or PostgreSQL)]
    SERVICES --> ROUTES[A* Road Graph]
    SERVICES --> SAFR[SAFR Reallocation Engine]
    SERVICES --> WS[Authenticated WebSocket Manager]
    WS --> UI
    GPS[GPS or Import Connector] --> API
    SIM[Demonstration Simulator] --> API
```

The application is organized into API routers, Pydantic schemas, SQLAlchemy models, core infrastructure, and domain services.

## 5. Data Model

Primary entities include:

- Roles and users
- Trucks and truck positions
- Excavators and dump sites
- Road nodes and directed road edges
- Intersection reservations
- Route history
- Truck assignments and assignment history
- Optimization runs and recommendations
- Dispatch approvals
- Operational events and affected equipment
- Fuel and production records
- Data-source connectors
- Audit logs

Every operational record carries or participates in a data-origin workflow: live, imported, manual, or demonstration.

## 6. Authentication and Authorization

The backend issues HS256 JWT access tokens and resolves the active user at each protected request. Passwords are bcrypt-hashed.

Role boundaries:

- Administrator: full system administration, users, integrations, demonstration setup, and settings.
- Fleet Manager: fleet operations, optimization settings, allocations, approvals, and reporting.
- Dispatcher: operational events, permitted dispatch changes, traffic, routing, and allocations.
- Viewer: read-only dashboard and reporting access.
- Driver: access to the assigned-truck portal, route, nearby trucks, and traffic awareness.

The login UI does not display credentials. Seed credentials are optional environment configuration values, not application-source literals.

## 7. Initial Allocation

The cost engine evaluates each truck-excavator pair. Hard constraints include:

- Truck availability
- Excavator availability
- Payload compatibility
- Excavator queue capacity
- Road reachability

The normalized objective is:

$$J = \alpha T + \beta Q + \gamma F + \lambda R + \mu C$$

Where:

- $T$ is travel time
- $Q$ is waiting time
- $F$ is fuel consumption
- $R$ is reassignment churn
- $C$ is congestion
- $\alpha, \beta, \gamma, \lambda, \mu$ are configurable weights

The optimizer supports Google OR-Tools Min-Cost Flow for initial allocation and CP-SAT for constrained allocation, fixed assignments, queue limits, and SAFR preservation.

## 8. Stability-Aware Affected-Fleet Reoptimization

SAFR reduces unnecessary reassignment churn during disruptions.

### Execution sequence

1. A breakdown, closure, congestion event, or manual trigger enters the SAFR engine.
2. `identify_affected_fleet()` identifies directly and indirectly affected trucks.
3. Existing assignments for unaffected trucks are fixed in CP-SAT when feasible.
4. Restricted optimization is attempted first.
5. The system expands to the wider fleet if:
   - restricted optimization is infeasible, or
   - waiting exceeds `max_acceptable_waiting_min`.
6. Safety constraints are validated for the recommendations.
7. The proposed allocation is compared with the current allocation using normalized cost and reassignment penalties.
8. It is applied only when it resolves infeasibility or strictly improves cost, unless explicitly force-applied by an authorized workflow.
9. A* routes and intersection reservations are recalculated.
10. Audit records and targeted WebSocket notifications are emitted.

This produces stability-aware dispatch decisions rather than optimizing every truck on every disruption.

## 9. A* Routing

The road network is represented as a directed NetworkX graph.

Routing behavior includes:

- Closed road exclusion
- Restricted-road handling
- Congestion and condition weighting
- Haversine admissible heuristic
- Turn-by-turn navigation data
- Alternative-route detection
- Route invalidation after road changes
- Intersection reservation scheduling

The intersection scheduler uses time windows and conflict detection, including delayed/conflict outcomes. It is a coordination aid and does not replace certified vehicle interlocks or mine collision-avoidance systems.

## 10. GPS and Driver Awareness

GPS ingestion validates:

- Coordinates
- Speed
- Heading
- Timestamp freshness and future timestamps
- Duplicate idempotency

The GPS service snaps valid positions to the road network with a configured maximum distance. Insufficiently supported positions are not considered confidently on-network.

The Driver Portal exposes:

- Assigned truck and assignment
- Active excavator or dump destination
- Road-snap status
- Stale-GPS status
- Remaining route and next turn
- Nearby trucks
- Relative movement
- Truck-to-truck conflict indicators
- Intersection reservations
- Map context
- Safety disclaimers

## 11. Event Flow

Operational events support breakdowns, closures, congestion, equipment availability changes, queue changes, and production changes.

Event processing includes:

- Deduplication keys
- Cooldown windows
- Severity classification
- Affected-equipment linkage
- State updates
- SAFR triggering
- Audit logging
- Real-time notifications

## 12. Real-Time Communication

Authenticated WebSocket clients connect to `/ws/fleet` using a JWT.

Broadcast and targeted event types include:

- Connected status
- GPS position updates
- Road status updates
- Operational events
- Reallocation decisions
- Driver dispatch updates
- Traffic alerts
- Fleet disruption notices
- Simulator ticks

The frontend reconnects with exponential backoff and closes the session on authentication rejection.

## 13. Data Origins

- Live: externally sourced or validated operational telemetry.
- Imported: bulk CSV or connector-origin records.
- Manual: records entered through operator workflows.
- Demonstration: clearly labeled synthetic workflow data.

Demonstration functionality is isolated and must not be interpreted as actual mine telemetry. External connectors remain unavailable until configured.

## 14. Frontend Navigation

### Core operator pages

- Operations Overview
- Fleet Map
- Truck and Excavator Management
- Truck Allocation
- Dispatch Changes
- Traffic Management
- Route Planning
- Disruption Center
- Operations Analytics
- Fuel and Productivity
- Reports

### Restricted pages

- Optimization Settings: Administrator and Fleet Manager
- User Management: Administrator
- Audit Logs: Administrator and Fleet Manager
- System and Integrations: Administrator

### Driver page

- Assigned route and truck awareness
- Live navigation
- Nearby truck information
- Alerts and safety information

## 15. API Groups

Main API areas:

- Authentication and users
- Health
- Trucks and GPS telemetry
- Excavators and dump sites
- Road nodes and edges
- Routing and intersection reservations
- Initial allocation and shift setup
- SAFR reallocation and approval
- Disruption events
- Analytics and reports
- Calibration and benchmarking
- Imports and connectors
- Audit records
- Demonstration seeding
- Real-time simulator
- WebSockets

## 16. Verification

Verified on the current implementation:

- Backend: 25 tests passed
- Frontend: 8 tests passed
- TypeScript compilation: passed
- Production frontend build: passed
- Backend health endpoint: database connected
- Frontend route: HTTP 200
- Administrator authentication: successful

A frontend bundle-size warning remains for the main JavaScript chunk. It is a performance optimization opportunity, not a build failure.

## 17. Deployment

Local development uses:

- Python 3.12 virtual environment managed with `uv`
- SQLite database
- Vite development server
- Uvicorn API server

Docker Compose is available for the production-oriented stack, including PostgreSQL and frontend/backend containers.

Before production deployment:

1. Generate a unique secret key.
2. Use PostgreSQL and encrypted backups.
3. Set secure seed passwords through environment variables.
4. Require password rotation for initial accounts.
5. Configure external GPS/FMS connectors explicitly.
6. Calibrate optimization weights using site-approved historical data.
7. Deploy TLS for API and WebSocket traffic.
8. Verify role permissions and audit retention.
9. Obtain operational approval for dispatch workflows.

## 18. Safety and Operational Limitations

SA-IMFMS is a decision-support system. It must not be described or used as a certified collision-avoidance system.

Operational decisions should remain subject to:

- Mine traffic rules
- Operator judgment
- Fleet-manager approval
- Road and equipment conditions
- Certified vehicle safety systems
- External GPS accuracy and freshness

## 19. Maintenance and Extension Areas

Recommended future work:

1. Split large frontend bundles through route-based code splitting.
2. Replace environment seed passwords with a one-time administrator bootstrap process.
3. Add external identity-provider integration.
4. Add database migration backups and restore automation.
5. Add live connector health monitoring.
6. Improve calibration with site-specific historical datasets.
7. Add formal role-permission policy tests across every API endpoint.
8. Add Playwright end-to-end browser tests.
9. Add Prometheus/OpenTelemetry metrics and alerting.
10. Define retention and archival policies for GPS, audit, and route history.
