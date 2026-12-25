import React, { useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  Cpu,
  FileText,
  Fuel,
  GitBranch,
  History,
  LayoutDashboard,
  LogOut,
  Map as MapIcon,
  Menu,
  Navigation,
  Pickaxe,
  Settings,
  Sliders,
  TrafficCone,
  Truck,
  Users,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useWebSocket } from "../context/WebSocketContext";

const NAV_GROUPS = [
  {
    section: "OPERATIONS & CORE",
    items: [
      { to: "/", label: "Operations Overview", icon: LayoutDashboard },
      { to: "/map", label: "Live Fleet Map", icon: MapIcon },
      { to: "/trucks", label: "Haul Trucks", icon: Truck },
      { to: "/excavators", label: "Excavators", icon: Pickaxe },
    ],
  },
  {
    section: "DISPATCH & ROUTING",
    items: [
      { to: "/allocation", label: "Shift Allocation", icon: Cpu, roles: ["administrator", "fleet_manager", "dispatcher"] },
      { to: "/reallocation", label: "Dispatch Reallocation", icon: GitBranch, roles: ["administrator", "fleet_manager", "dispatcher"] },
      { to: "/traffic", label: "Traffic Control", icon: TrafficCone },
      { to: "/routes", label: "Route Planning", icon: Navigation },
      { to: "/disruptions", label: "Incident Center", icon: AlertTriangle, roles: ["administrator", "fleet_manager", "dispatcher"] },
    ],
  },
  {
    section: "ANALYTICS & REPORTS",
    items: [
      { to: "/analytics", label: "Fleet Analytics", icon: BarChart3 },
      { to: "/fuel", label: "Fuel & Tonnage", icon: Fuel },
      { to: "/reports", label: "Shift Reports", icon: FileText, roles: ["administrator", "fleet_manager", "dispatcher", "viewer"] },
    ],
  },
  {
    section: "ADMINISTRATION",
    items: [
      { to: "/calibration", label: "Dispatch Weights", icon: Sliders, roles: ["administrator", "fleet_manager"] },
      { to: "/users", label: "User Access", icon: Users, roles: ["administrator"] },
      { to: "/audit", label: "Activity Log", icon: History, roles: ["administrator", "fleet_manager"] },
      { to: "/settings", label: "Integrations", icon: Settings, roles: ["administrator"] },
    ],
  },
];

export const Layout: React.FC = () => {
  const { user, logout, hasRole } = useAuth();
  const { wsStatus, subscribe } = useWebSocket();
  const [liveNotice, setLiveNotice] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    return subscribe((msg) => {
      if (msg.type === "reallocation_auto_applied" || msg.type === "reallocation_approved") {
        setLiveNotice(
          `${msg.type === "reallocation_auto_applied" ? "Auto-Reallocation" : "Dispatch"} Applied (Run #${
            msg.payload.run_id
          }): ${msg.payload.assignments_changed_count} changed, ${msg.payload.preserved_count} preserved.`
        );
      } else if (msg.type === "operational_event") {
        setLiveNotice(`Operational Event [${msg.payload.severity}]: ${msg.payload.title}`);
      } else if (msg.type === "road_status_updated") {
        setLiveNotice(
          `Road ${msg.payload.edge_code} updated: ${msg.payload.is_available ? "Open" : "CLOSED"} (Congestion ${Math.round((msg.payload.congestion_level || 0) * 100)}%).`
        );
      } else if (msg.type === "driver_dispatch_updated") {
        setLiveNotice(
          `Dispatch Updated: Proceed to ${msg.payload.excavator_code || "updated destination"}${
            msg.payload.excavator_location ? ` (${msg.payload.excavator_location})` : ""
          }.`
        );
      } else if (msg.type === "road_traffic_alert") {
        setLiveNotice(`Traffic Alert: ${msg.payload.title}`);
      }
    });
  }, [subscribe]);

  const isDriver = user?.role.name === "driver";
  const visibleGroups = isDriver
    ? [
        {
          section: "DRIVER PORTAL",
          items: [{ to: "/driver", label: "My Route & Fleet Map", icon: Navigation }],
        },
      ]
    : NAV_GROUPS.map((g) => ({
        section: g.section,
        items: g.items.filter((item) => !item.roles || hasRole(...item.roles)),
      })).filter((g) => g.items.length > 0);

  const sidebarContent = (
    <>
      <div className="px-4 py-4 border-b border-cream-300 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-terracotta-100 border border-terracotta-200 flex items-center justify-center text-terracotta-600">
            <Activity className="w-4 h-4" />
          </div>
          <div>
            <div className="font-bold text-sm text-navy-900 tracking-tight leading-tight">Haulage Dispatch</div>
            <p className="text-[11px] text-navy-600 leading-tight mt-0.5">Fleet Operations</p>
          </div>
        </div>
        <button
          onClick={() => setMobileMenuOpen(false)}
          className="md:hidden text-navy-600 hover:text-navy-900 p-1"
          aria-label="Close navigation menu"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto py-3 px-3 space-y-4">
        {visibleGroups.map((group) => (
          <div key={group.section} className="space-y-1">
            <div className="px-2.5 text-[10px] font-semibold tracking-wider text-navy-600/80 uppercase">
              {group.section}
            </div>
            {group.items.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === "/"}
                  onClick={() => setMobileMenuOpen(false)}
                  className={({ isActive }) =>
                    `flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium transition-colors ${
                      isActive
                        ? "bg-terracotta-600 text-white shadow-sm"
                        : "text-navy-800 hover:bg-cream-200 hover:text-navy-900"
                    }`
                  }
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </NavLink>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="p-3 border-t border-cream-300 text-xs space-y-2 bg-cream-50">
        <div className="flex items-center justify-between">
          <span className="text-navy-600">Telemetry Link</span>
          <span
            className={`inline-flex items-center gap-1 font-medium ${
              wsStatus === "connected"
                ? "text-emerald-700"
                : wsStatus === "reconnecting"
                ? "text-amber-700"
                : "text-red-700"
            }`}
          >
            {wsStatus === "connected" ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
            {wsStatus === "connected"
              ? "Connected"
              : wsStatus === "reconnecting"
              ? "Reconnecting..."
              : "Disconnected"}
          </span>
        </div>
        <div className="p-2 rounded-xl bg-cream-200/70 border border-cream-300 flex items-center gap-2">
          <div className="w-7 h-7 rounded-full bg-terracotta-100 text-terracotta-700 font-bold flex items-center justify-center text-xs shrink-0">
            {(user?.full_name || "U").charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <div className="text-navy-900 font-semibold truncate leading-tight">{user?.full_name}</div>
            <div className="text-[11px] text-navy-600 capitalize leading-tight">{user?.role.name.replace("_", " ")}</div>
          </div>
        </div>
        <button
          onClick={logout}
          className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white border border-cream-300 hover:bg-cream-200 text-navy-800 font-medium transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Sign Out</span>
        </button>
      </div>
    </>
  );

  return (
    <div className="min-h-screen flex bg-cream-100">
      <aside className="hidden md:flex w-64 bg-cream-50 text-navy-900 flex-col shrink-0 border-r border-cream-300">
        {sidebarContent}
      </aside>

      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div className="fixed inset-0 bg-navy-950/40" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative z-10 w-64 bg-cream-50 text-navy-900 flex flex-col border-r border-cream-300">
            {sidebarContent}
          </aside>
        </div>
      )}

      <main className="flex-1 flex flex-col min-w-0">
        <header className="bg-cream-50 border-b border-cream-300 px-4 md:px-6 py-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="md:hidden p-1.5 rounded-xl border border-cream-300 text-navy-900 bg-white"
              aria-label="Open navigation menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <h1 className="text-xs sm:text-sm font-bold text-navy-900 truncate">
              Open-Pit Haulage &amp; Fleet Operations
            </h1>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <span
              className={`md:hidden inline-flex items-center gap-1 text-xs font-medium ${
                wsStatus === "connected"
                  ? "text-emerald-700"
                  : wsStatus === "reconnecting"
                  ? "text-amber-700"
                  : "text-red-700"
              }`}
            >
              {wsStatus === "connected" ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">
                {wsStatus === "connected" ? "Connected" : wsStatus === "reconnecting" ? "Reconnecting..." : "Disconnected"}
              </span>
            </span>
            <div className="hidden sm:flex items-center gap-2 px-3 py-1 rounded-full bg-cream-200/80 border border-cream-300 text-xs text-navy-700 font-medium">
              <span>{user?.full_name}</span>
              <span className="px-2 py-0.5 rounded-full bg-terracotta-100 text-terracotta-700 text-[10px] font-semibold capitalize">
                {user?.role.name.replace("_", " ")}
              </span>
            </div>
          </div>
        </header>
        {liveNotice && (
          <div className="bg-terracotta-50 border-b border-terracotta-200 px-4 md:px-6 py-2 flex items-center justify-between text-xs text-navy-900">
            <div className="flex items-center gap-2">
              <Bell className="w-3.5 h-3.5 text-terracotta-600 shrink-0" />
              <span>{liveNotice}</span>
            </div>
            <button onClick={() => setLiveNotice(null)} aria-label="Dismiss notification" className="text-navy-700 hover:text-terracotta-700">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        <div className="flex-1 p-4 md:p-6 overflow-y-auto">
          <Outlet />
        </div>
      </main>
    </div>
  );
};
