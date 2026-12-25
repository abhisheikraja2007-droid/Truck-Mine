import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { setToken } from "../api/client";

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  static OPEN = 1;
  readyState = 1;
  url: string;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }
  send(msg: string) {
    this.sent.push(msg);
  }
  close() {
    this.readyState = 3;
  }
}

describe("SA-IMFMS Application", () => {
  beforeEach(() => {
    localStorage.clear();
    MockWebSocket.instances = [];
    vi.stubGlobal("WebSocket", MockWebSocket as unknown as typeof WebSocket);
    window.history.pushState({}, "", "/");
  });

  it("renders the login page when unauthenticated", () => {
    render(<App />);
    expect(screen.getByText(/Open-Pit Mining Fleet Operations & Dispatch Control/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Sign In/i })).toBeInTheDocument();
  });

  it("enforces driver role route isolation and authenticates WebSocket with token", async () => {
    setToken("test-driver-jwt");
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/auth/me")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                id: 10,
                username: "driver101",
                email: "driver101@mining-fleet.local",
                full_name: "Driver 101",
                is_active: true,
                role: { id: 5, name: "driver" },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            )
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ detail: "Not mocked" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          })
        );
      })
    );

    // Attempt to access admin route /users directly as a driver
    window.history.pushState({}, "", "/users");
    render(<App />);

    // Driver should be redirected away from /users to /driver and see only driver nav
    expect(await screen.findByText(/My Route & Fleet Map/i)).toBeInTheDocument();
    expect(window.location.pathname).toBe("/driver");
    expect(screen.queryByText(/User Access/i)).not.toBeInTheDocument();

    // WebSocket must connect with JWT token query param and update connection status + reconnect
    expect(MockWebSocket.instances.length).toBe(1);
    expect(MockWebSocket.instances[0].url).toContain("/ws/fleet?token=test-driver-jwt");

    await act(async () => {
      MockWebSocket.instances[0].onopen?.();
    });
    expect(screen.getAllByText("Connected").length).toBeGreaterThanOrEqual(1);

    await act(async () => {
      MockWebSocket.instances[0].onclose?.();
    });
    expect(screen.getAllByText("Reconnecting...").length).toBeGreaterThanOrEqual(1);
  });

  it("redirects non-admin operators away from /users and shows live reallocation notification", async () => {
    setToken("test-mgr-jwt");
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/auth/me")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                id: 2,
                username: "manager",
                email: "manager@mining-fleet.local",
                full_name: "Fleet Manager",
                is_active: true,
                role: { id: 2, name: "fleet_manager" },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            )
          );
        }
        if (url.includes("/api/analytics/overview")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ fleet_counts: {}, kpis: {}, data_origins_present: [], recent_optimization_runs: [] }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            )
          );
        }
        return Promise.resolve(new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }));
      })
    );

    window.history.pushState({}, "", "/users");
    render(<App />);

    expect(await screen.findByText(/Fleet Operations Overview/i)).toBeInTheDocument();
    expect(window.location.pathname).toBe("/");

    await act(async () => {
      MockWebSocket.instances[0].onopen?.();
      MockWebSocket.instances[0].onmessage?.({
        data: JSON.stringify({
          type: "reallocation_auto_applied",
          payload: { run_id: 7, assignments_changed_count: 2, preserved_count: 8 },
        }),
      });
    });

    expect(screen.getByText(/Auto-Reallocation Applied \(Run #7\): 2 changed, 8 preserved\./i)).toBeInTheDocument();
  });
});
