import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Cpu, Database, Fuel, Pickaxe, RefreshCw, Truck } from "lucide-react";
import { apiRequest } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { useAuth } from "../context/AuthContext";
import { formatLabel, sanitizeDisplayText } from "../utils/displayFormat";

const SHOW_DEV_TOOLS = import.meta.env.VITE_DEV_TOOLS === "true";

export const OverviewDashboard: React.FC = () => {
  const { hasRole } = useAuth();
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const loadOverview = async () => {
    setLoading(true);
    try {
      const res = await apiRequest("/api/analytics/overview");
      setData(res);
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOverview();
  }, []);

  const handleSeedDemo = async () => {
    setSeeding(true);
    try {
      const res = await apiRequest("/api/demo/seed", { method: "POST" });
      setMsg(res.message);
      await loadOverview();
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setSeeding(false);
    }
  };

  if (loading && !data) {
    return <div className="text-sm text-slate-500">Loading fleet overview...</div>;
  }

  const counts = data?.fleet_counts || {};
  const kpis = data?.kpis || {};

  return (
    <div className="space-y-6">
      <div className="bg-white p-5 rounded-2xl border border-cream-300 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div>
          <span className="inline-block px-2.5 py-0.5 rounded-full bg-cream-200 text-navy-700 text-[11px] font-medium mb-2">
            Open-Pit Haul Dispatch
          </span>
          <h2 className="text-xl font-bold text-navy-900">Fleet Operations Overview</h2>
          <p className="text-xs text-navy-600 mt-1">
            Real-time fleet utilization, shovel availability, haulage throughput, and dispatch activity.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {SHOW_DEV_TOOLS && hasRole("administrator") && counts.total_trucks === 0 && (
            <button
              onClick={handleSeedDemo}
              disabled={seeding}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-terracotta-600 hover:bg-terracotta-700 text-white text-xs font-semibold shadow-sm"
            >
              <Database className="w-3.5 h-3.5" />
              {seeding ? "Initializing..." : "Initialize Fleet"}
            </button>
          )}
          <Link
            to="/reallocation"
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-terracotta-600 hover:bg-terracotta-700 text-white text-xs font-semibold shadow-sm"
          >
            Manage Dispatch
          </Link>
          <button
            onClick={loadOverview}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cream-50 border border-cream-300 hover:bg-cream-200 text-xs font-medium text-navy-800"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {msg && (
        <div className="p-3 rounded-xl bg-terracotta-50 border border-terracotta-200 text-xs text-navy-900">
          {sanitizeDisplayText(msg)}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-4 rounded-2xl border border-cream-300 shadow-sm">
          <div className="flex items-center justify-between text-xs text-navy-600 font-medium">
            <span>Fleet Utilization</span>
            <span className="p-1.5 rounded-xl bg-terracotta-100 text-terracotta-600">
              <Truck className="w-4 h-4" />
            </span>
          </div>
          <div className="text-2xl font-bold text-navy-900 mt-1">{kpis.fleet_utilization_pct ?? 0}%</div>
          <div className="text-xs text-navy-600 mt-1">
            {counts.assigned_trucks ?? 0} assigned / {counts.total_trucks ?? 0} total trucks
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-cream-300 shadow-sm">
          <div className="flex items-center justify-between text-xs text-navy-600 font-medium">
            <span>Excavator Availability</span>
            <span className="p-1.5 rounded-xl bg-terracotta-100 text-terracotta-600">
              <Pickaxe className="w-4 h-4" />
            </span>
          </div>
          <div className="text-2xl font-bold text-navy-900 mt-1">
            {counts.operational_excavators ?? 0} / {counts.total_excavators ?? 0}
          </div>
          <div className="text-xs text-navy-600 mt-1">
            {counts.unavailable_excavators ?? 0} unavailable
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-cream-300 shadow-sm">
          <div className="flex items-center justify-between text-xs text-navy-600 font-medium">
            <span>Avg Waiting &amp; Est. Fuel</span>
            <span className="p-1.5 rounded-xl bg-terracotta-100 text-terracotta-600">
              <Fuel className="w-4 h-4" />
            </span>
          </div>
          <div className="text-2xl font-bold text-navy-900 mt-1">{kpis.avg_truck_waiting_min ?? 0} min</div>
          <div className="text-xs text-navy-600 mt-1">
            Est. Fuel: {kpis.estimated_fuel_liters ?? 0} L
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-cream-300 shadow-sm">
          <div className="flex items-center justify-between text-xs text-navy-600 font-medium">
            <span>Active Disruptions</span>
            <span className="p-1.5 rounded-xl bg-terracotta-100 text-terracotta-600">
              <AlertTriangle className="w-4 h-4" />
            </span>
          </div>
          <div className="text-2xl font-bold text-navy-900 mt-1">{kpis.active_disruptions ?? 0}</div>
          <div className="text-xs text-navy-600 mt-1">
            Material Hauled: {kpis.material_transported_tonnes ?? 0} t
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white p-5 rounded-lg border border-slate-200">
          <h3 className="text-sm font-semibold text-navy-900 mb-3">Truck Status Breakdown</h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            {[
              ["Available", counts.available_trucks],
              ["Assigned", counts.assigned_trucks],
              ["In Transit", counts.in_transit_trucks],
              ["Loading", counts.loading_trucks],
              ["Idle", counts.idle_trucks],
              ["Maintenance", counts.maintenance_trucks],
              ["Breakdown", counts.breakdown_trucks],
            ].map(([label, val]) => (
              <div key={String(label)} className="p-2.5 bg-slate-50 rounded border border-slate-100">
                <div className="text-slate-500">{label}</div>
                <div className="text-base font-bold text-navy-900">{val ?? 0}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-white p-5 rounded-lg border border-slate-200">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-navy-900">Recent Dispatch Activity</h3>
            <Cpu className="w-4 h-4 text-teal-600" />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-2">Run</th>
                  <th className="py-2">Category</th>
                  <th className="py-2">Changed</th>
                  <th className="py-2">Preserved</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data?.recent_optimization_runs || []).map((r: any) => (
                  <tr key={r.id}>
                    <td className="py-2 font-medium">#{r.id}</td>
                    <td className="py-2">{formatLabel(r.run_type)}</td>
                    <td className="py-2">{r.assignments_changed_count}</td>
                    <td className="py-2">{r.preserved_count}</td>
                    <td className="py-2">
                      <StatusBadge value={r.approval_status} />
                    </td>
                  </tr>
                ))}
                {(data?.recent_optimization_runs || []).length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-slate-400">
                      No dispatch runs recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
