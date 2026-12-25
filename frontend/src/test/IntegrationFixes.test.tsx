import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { setToken } from "../api/client";
import { AuthProvider } from "../context/AuthContext";
import { WebSocketProvider } from "../context/WebSocketContext";
import { DisruptionCenter } from "../pages/DisruptionCenter";
import { DynamicReallocation } from "../pages/DynamicReallocation";

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  static OPEN = 1;
  readyState = 1;
  url: string;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev?: { code?: number }) => void) | null = null;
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

describe("Module 5 Integration Fixes", () => {
  beforeEach(() => {
    localStorage.clear();
    MockWebSocket.instances = [];
    vi.stubGlobal("WebSocket", MockWebSocket as unknown as typeof WebSocket);
    window.history.pushState({}, "", "/");
  });

  it("stops WebSocket reconnect loop and logs out on WS 1008 auth rejection", async () => {
    setToken("expired-jwt");
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).includes("/api/auth/me")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                id: 2,
                username: "manager",
                email: "mgr@mining.local",
                full_name: "Manager",
                is_active: true,
                role: { id: 2, name: "fleet_manager" },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            )
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ fleet_counts: {}, kpis: {}, data_origins_present: [], recent_optimization_runs: [] }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        );
      })
    );

    render(<App />);
    expect(await screen.findByText(/Fleet Operations Overview/i)).toBeInTheDocument();
    expect(MockWebSocket.instances.length).toBe(1);

    // Server rejects expired JWT with 1008 -> clears token & returns to Login page without infinite reconnect
    await act(async () => {
      MockWebSocket.instances[0].onclose?.({ code: 1008 });
    });

    expect(await screen.findByRole("button", { name: /Sign In/i })).toBeInTheDocument();
    expect(localStorage.getItem("sa_imfms_token")).toBeNull();
    expect(MockWebSocket.instances.length).toBe(1);
  });

  it("allows selecting trucks or excavators for equipment_available in DisruptionCenter", async () => {
    setToken("mgr-jwt");
    let postedBody: any = null;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/auth/me")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                id: 2, username: "manager", email: "m@m.local", full_name: "Mgr", is_active: true,
                role: { id: 2, name: "fleet_manager" },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            )
          );
        }
        if (url.endsWith("/api/events") && init?.method === "POST") {
          postedBody = JSON.parse(String(init.body));
          return Promise.resolve(
            new Response(JSON.stringify({ deduplicated: false, optimization_run_id: 4 }), {
              status: 201,
              headers: { "Content-Type": "application/json" },
            })
          );
        }
        if (url.includes("/api/trucks")) {
          return Promise.resolve(
            new Response(JSON.stringify([{ id: 7, truck_code: "TRK-107", status: "Breakdown" }]), {
              status: 200, headers: { "Content-Type": "application/json" },
            })
          );
        }
        if (url.includes("/api/excavators")) {
          return Promise.resolve(
            new Response(JSON.stringify([{ id: 3, excavator_code: "EX-03", status: "Breakdown" }]), {
              status: 200, headers: { "Content-Type": "application/json" },
            })
          );
        }
        return Promise.resolve(new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } }));
      })
    );

    render(
      <AuthProvider>
        <WebSocketProvider>
          <DisruptionCenter />
        </WebSocketProvider>
      </AuthProvider>
    );

    const typeSelect = (await screen.findAllByRole("combobox"))[0];
    fireEvent.change(typeSelect, { target: { value: "equipment_available" } });

    const targetSelect = screen.getAllByRole("combobox")[1];
    fireEvent.change(targetSelect, { target: { value: "exc:3" } });

    fireEvent.change(screen.getByPlaceholderText(/Event summary/i), { target: { value: "EX-03 repaired" } });
    fireEvent.click(screen.getByRole("button", { name: /Log Incident & Recalculate/i }));

    expect(await screen.findByText(/Dispatch Run #4 generated/i)).toBeInTheDocument();
    expect(postedBody.excavator_ids).toEqual([3]);
    expect(postedBody.truck_ids).toEqual([]);
  });

  it("displays constraint_violations and infeasibility_explanation in DynamicReallocation", async () => {
    setToken("mgr-jwt");
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/auth/me")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                id: 2, username: "manager", email: "m@m.local", full_name: "Mgr", is_active: true,
                role: { id: 2, name: "fleet_manager" },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            )
          );
        }
        if (url.includes("/api/reallocation/runs")) {
          return Promise.resolve(
            new Response(
              JSON.stringify([
                {
                  id: 12,
                  run_type: "safr_reallocation",
                  status: "completed",
                  approval_status: "Rejected",
                  affected_truck_ids: [1],
                  preserved_truck_ids: [],
                  assignments_changed_count: 1,
                  expected_waiting_diff_min: 0,
                  estimated_fuel_impact_liters: 0,
                  infeasibility_explanation: "No safe fallback route.",
                  constraint_violations: ["Capacity safety violation: TRK-101 (220t) > EX-01 (150t)."],
                  recommendations: [],
                },
              ]),
              { status: 200, headers: { "Content-Type": "application/json" } }
            )
          );
        }
        return Promise.resolve(new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } }));
      })
    );

    render(
      <AuthProvider>
        <WebSocketProvider>
          <DynamicReallocation />
        </WebSocketProvider>
      </AuthProvider>
    );

    expect(await screen.findByText(/Safety \/ Constraint Violations:/i)).toBeInTheDocument();
    expect(screen.getByText(/Capacity safety violation: TRK-101/i)).toBeInTheDocument();
    expect(screen.getByText(/No safe fallback route\./i)).toBeInTheDocument();
  });
});
