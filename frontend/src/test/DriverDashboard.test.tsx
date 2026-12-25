import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../api/client";
import { AuthProvider } from "../context/AuthContext";
import { WebSocketProvider } from "../context/WebSocketContext";
import { DriverDashboard } from "../pages/DriverDashboard";

const { polylineSpy, circleMarkerSpy } = vi.hoisted(() => ({
  polylineSpy: vi.fn(() => ({ bindPopup: () => ({ addTo: () => {} }), addTo: () => {} })),
  circleMarkerSpy: vi.fn(() => ({ bindPopup: () => ({ addTo: () => {} }), addTo: () => {} })),
}));

vi.mock("leaflet", () => {
  const mapObj = {
    setView: vi.fn().mockReturnThis(),
    eachLayer: vi.fn(),
    removeLayer: vi.fn(),
    fitBounds: vi.fn(),
  };
  return {
    default: {
      map: vi.fn(() => mapObj),
      tileLayer: vi.fn(() => ({ addTo: vi.fn() })),
      TileLayer: class {},
      polyline: polylineSpy,
      circleMarker: circleMarkerSpy,
      latLngBounds: vi.fn((pts) => pts),
    },
  };
});

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  static OPEN = 1;
  readyState = 1;
  url: string;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }
  send() {}
  close() {
    this.readyState = 3;
  }
}

function buildDriverPayload(overrides: Record<string, any> = {}) {
  return {
    my_truck: {
      id: 1,
      truck_code: "TRK-101",
      name: "Haul Truck 101",
      status: "Traveling to excavator",
      current_location: "North Spine Road",
      latitude: -23.51,
      longitude: 118.615,
      current_speed_kmh: 36,
      heading_deg: 90,
      direction_cardinal: "E",
      data_origin: "demonstration",
      location_source: "demonstration_dataset",
      last_gps_at: "2026-12-24T17:00:00Z",
      last_updated: "2026-12-24T17:00:00Z",
      is_stale: true,
      is_live_gps: false,
      position_age_sec: 185,
      gps_warning: "GPS position is stale (185s old, threshold 120s).",
      road_position: {
        sufficient: true,
        current_edge_id: 1,
        current_edge_code: "E-01",
        nearest_intersection: { node_id: 2, node_code: "N-INT1", name: "North Int", distance_km: 0.25 },
      },
      current_road_condition: {
        edge_id: 1,
        edge_code: "E-01",
        name: "North Spine Road",
        congestion_level: 0.35,
        road_condition: "Good",
        current_speed_kmh: 40,
        max_speed_kmh: 45,
      },
    },
    destination: {
      type: "excavator",
      id: 1,
      code: "EX-01",
      name: "Hitachi EX3600",
      location_name: "North Bench Face",
      latitude: -23.501,
      longitude: 118.618,
    },
    assignment: {
      estimated_travel_min: 4.5,
      estimated_waiting_min: 2.0,
      estimated_fuel_liters: 12.1,
    },
    route: { reachable: true, node_path: [1, 2, 5], edge_path: [1, 4], total_distance_km: 1.95 },
    navigation: {
      route_status: "alternative_route_active",
      is_alternative_route: true,
      alternative_reason: "Alternative A* route active avoiding closed road E-DIR.",
      remaining_distance_km: 1.65,
      estimated_arrival_min: 3.8,
      next_turn: {
        step: 2,
        action: "Turn left",
        instruction: "Turn left on Bench Spur (E-04) toward North Bench Face",
      },
      turn_by_turn: [
        { step: 1, action: "Head E", instruction: "Head E on North Spine (E-01) toward North Int", distance_km: 0.85, congestion_level: 0.35 },
        { step: 2, action: "Turn left", instruction: "Turn left on Bench Spur (E-04) toward North Bench Face", distance_km: 1.1, congestion_level: 0.15 },
        { step: 3, action: "Arrive", instruction: "Arrive at EX-01 — North Bench Face (excavator)", distance_km: 0, congestion_level: 0 },
      ],
      waypoints: [
        { node_id: 1, latitude: -23.515, longitude: 118.61 },
        { node_id: 2, latitude: -23.51, longitude: 118.616 },
        { node_id: 5, latitude: -23.501, longitude: 118.618 },
      ],
    },
    nearby_trucks: [
      {
        id: 2,
        truck_code: "TRK-102",
        status: "Assigned",
        current_location: "North Int",
        latitude: -23.51,
        longitude: 118.618,
        distance_km: 0.32,
        distance_m: 320,
        is_nearby: true,
        current_speed_kmh: 28,
        heading_deg: 270,
        direction_cardinal: "W",
        movement_status: "approaching",
        assigned_excavator_code: "EX-02",
        assigned_excavator_location: "East Pit",
        is_stale: false,
      },
    ],
    other_trucks: [
      {
        id: 2,
        truck_code: "TRK-102",
        status: "Assigned",
        current_location: "North Int",
        latitude: -23.51,
        longitude: 118.618,
        distance_km: 0.32,
        distance_m: 320,
        is_nearby: true,
        current_speed_kmh: 28,
        heading_deg: 270,
        direction_cardinal: "W",
        movement_status: "approaching",
        assigned_excavator_code: "EX-02",
        assigned_excavator_location: "East Pit",
        is_stale: false,
      },
    ],
    traffic_alerts: [
      {
        alert_type: "opposite_direction_traffic",
        severity: "Critical",
        title: "Oncoming Truck TRK-102",
        message: "TRK-102 is traveling in the opposite direction (320 m away on E-01).",
        audible_alert: true,
      },
    ],
    intersection_reservations: [
      {
        id: 9,
        node_id: 2,
        node_code: "N-INT1",
        node_name: "North Int",
        estimated_arrival: "2026-12-24T17:02:00Z",
        waiting_delay_sec: 15,
        status: "Conflict_Delayed",
      },
    ],
    map_context: {
      nodes: [
        { id: 1, node_code: "N-YARD", name: "Yard", node_type: "yard", latitude: -23.515, longitude: 118.61, is_intersection: false },
        { id: 2, node_code: "N-INT1", name: "North Int", node_type: "intersection", latitude: -23.51, longitude: 118.616, is_intersection: true },
        { id: 5, node_code: "N-EX1", name: "EX-01", node_type: "excavator", latitude: -23.501, longitude: 118.618, is_intersection: false },
      ],
      edges: [
        { id: 1, edge_code: "E-01", name: "North Spine", from_node_id: 1, to_node_id: 2, distance_km: 0.85, current_speed_kmh: 40, max_speed_kmh: 45, congestion_level: 0.35, road_condition: "Good", is_available: true, is_restricted: false },
        { id: 4, edge_code: "E-04", name: "Bench Spur", from_node_id: 2, to_node_id: 5, distance_km: 1.1, current_speed_kmh: 36, max_speed_kmh: 40, congestion_level: 0.15, road_condition: "Good", is_available: true, is_restricted: false },
      ],
      excavators: [
        { id: 1, excavator_code: "EX-01", name: "Hitachi", location_name: "North Bench Face", latitude: -23.501, longitude: 118.618, status: "Operational", is_available: true, max_queue_capacity: 6, assigned_truck_count: 1 },
      ],
      dump_sites: [
        { id: 1, site_code: "DMP-1", name: "Primary Crusher", material_type: "Ore", latitude: -23.518, longitude: 118.629, node_id: 8 },
      ],
    },
    safety_disclaimer: "Decision-support warnings only; never replace vehicle safety systems.",
    ...overrides,
  };
}

describe("DriverDashboard In-Cab Interface", () => {
  beforeEach(() => {
    localStorage.clear();
    polylineSpy.mockClear();
    circleMarkerSpy.mockClear();
    MockWebSocket.instances = [];
    vi.stubGlobal("WebSocket", MockWebSocket as unknown as typeof WebSocket);
  });

  it("renders full driver awareness, stale GPS warning, nearby trucks, alerts, and map layers", async () => {
    setToken("drv-jwt");
    const payload = buildDriverPayload();

    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/auth/me")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                id: 11,
                username: "driver101",
                email: "d101@mining.local",
                full_name: "Driver 101",
                is_active: true,
                role: { id: 5, name: "driver" },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            )
          );
        }
        if (url.includes("/api/driver/my-assignment")) {
          return Promise.resolve(
            new Response(JSON.stringify(payload), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            })
          );
        }
        return Promise.resolve(new Response("{}", { status: 404 }));
      })
    );

    render(
      <AuthProvider>
        <WebSocketProvider>
          <DriverDashboard />
        </WebSocketProvider>
      </AuthProvider>
    );

    expect(await screen.findByText(/In-Cab Driver Portal — TRK-101/i)).toBeInTheDocument();
    expect(screen.getByText(/Stale GPS Position Warning:/i)).toBeInTheDocument();
    expect(screen.queryByText(/demonstration/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Oncoming Truck TRK-102/i)).toBeInTheDocument();
    expect(screen.getAllByText(/EX-01 — North Bench Face/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Turn left on Bench Spur \(E-04\) toward North Bench Face/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/36 km\/h/i)).toBeInTheDocument();
    expect(screen.getByText(/E \(90°\)/i)).toBeInTheDocument();
    expect(screen.getAllByText(/320 m/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Approaching")).toBeInTheDocument();
    expect(screen.getByText(/Decision-support warnings only/i)).toBeInTheDocument();

    // Map drew 2 road edges + 1 A* route polyline
    expect(polylineSpy.mock.calls.length).toBe(3);

    // Sound alerts toggle works
    const soundBtn = screen.getByRole("button", { name: /Sound Alerts: Off/i });
    fireEvent.click(soundBtn);
    expect(screen.getByRole("button", { name: /Sound Alerts: On/i })).toBeInTheDocument();
  });

  it("updates immediately on WebSocket dispatch change and displays dump-site destination", async () => {
    setToken("drv-jwt");
    let callCount = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/auth/me")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                id: 11,
                username: "driver101",
                email: "d101@mining.local",
                full_name: "Driver 101",
                is_active: true,
                role: { id: 5, name: "driver" },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            )
          );
        }
        if (url.includes("/api/driver/my-assignment")) {
          callCount += 1;
          const p =
            callCount === 1
              ? buildDriverPayload()
              : buildDriverPayload({
                  destination: {
                    type: "dump_site",
                    id: 1,
                    code: "DMP-1",
                    name: "Primary Crusher",
                    location_name: "Primary Crusher",
                    latitude: -23.518,
                    longitude: 118.629,
                  },
                });
          return Promise.resolve(
            new Response(JSON.stringify(p), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            })
          );
        }
        return Promise.resolve(new Response("{}", { status: 404 }));
      })
    );

    render(
      <AuthProvider>
        <WebSocketProvider>
          <DriverDashboard />
        </WebSocketProvider>
      </AuthProvider>
    );

    expect((await screen.findAllByText(/EX-01 — North Bench Face/i)).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Live telemetry connection is/i)).toBeInTheDocument();

    await act(async () => {
      MockWebSocket.instances[0].onopen?.();
      MockWebSocket.instances[0].onmessage?.({
        data: JSON.stringify({
          type: "driver_dispatch_updated",
          payload: { reason: "Reassigned to Primary Crusher dump site." },
        }),
      });
    });

    expect((await screen.findAllByText(/DMP-1 — Primary Crusher/i)).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Reassigned to Primary Crusher dump site\./i)).toBeInTheDocument();
  });
});
