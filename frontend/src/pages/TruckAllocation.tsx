import React, { useEffect, useState } from "react";
import { Check, Cpu } from "lucide-react";
import { apiRequest } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { useAuth } from "../context/AuthContext";
import { formatLabel, sanitizeDisplayText } from "../utils/displayFormat";

export const TruckAllocation: React.FC = () => {
  const { hasRole } = useAuth();
  const [run, setRun] = useState<any>(null);
  const [nodes, setNodes] = useState<any[]>([]);
  const [activeTruckCount, setActiveTruckCount] = useState<number>(10);
  const [defaultNodeId, setDefaultNodeId] = useState<string>("");
  const [useCpSat, setUseCpSat] = useState(false);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const loadLatestRun = async () => {
    const [runs, nList] = await Promise.all([
      apiRequest<any[]>("/api/reallocation/runs"),
      apiRequest<any[]>("/api/road-network/nodes"),
    ]);
    setNodes(nList);
    if (nList.length > 0 && !defaultNodeId) setDefaultNodeId(String(nList[0].id));
    const allocRun = runs.find((r) => r.run_type === "initial_allocation") || runs[0];
    if (allocRun) setRun(allocRun);
  };

  useEffect(() => {
    loadLatestRun();
  }, []);

  const handleShiftAutoSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setMsg(null);
    try {
      const res = await apiRequest("/api/optimization/shift-setup", {
        method: "POST",
        body: JSON.stringify({
          active_truck_count: Number(activeTruckCount),
          default_node_id: defaultNodeId ? Number(defaultNodeId) : null,
        }),
      });
      setRun(res);
      setMsg(
        `Shift Auto-Dispatch complete: ${res.recommendations?.length || 0} trucks automatically assigned to optimal excavators in ${res.execution_duration_ms} ms.`
      );
    } catch (err: any) {
      setMsg(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleRunAllocation = async () => {
    setLoading(true);
    setMsg(null);
    try {
      const res = await apiRequest("/api/optimization/allocate", {
        method: "POST",
        body: JSON.stringify({ use_cp_sat: useCpSat, apply_immediately: true }),
      });
      setRun(res);
      setMsg(`Shift allocation applied across active fleet in ${res.execution_duration_ms} ms.`);
    } catch (err: any) {
      setMsg(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleApprove = async () => {
    if (!run) return;
    try {
      const updated = await apiRequest(`/api/reallocation/${run.id}/approve`, {
        method: "POST",
        body: JSON.stringify({ notes: "Approved from Truck Allocation page" }),
      });
      setRun(updated);
      setMsg("Allocation approved and applied to fleet.");
    } catch (err: any) {
      setMsg(err.message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-navy-900">Shift Allocation</h2>
          <p className="text-xs text-slate-500">
            Assign active haul trucks across available shovels to minimize cycle wait, travel time, and fuel burn.
          </p>
        </div>
        {hasRole("administrator", "fleet_manager", "dispatcher") && (
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={useCpSat}
                onChange={(e) => setUseCpSat(e.target.checked)}
              />
              <span>Enforce Grade &amp; Queue Limits</span>
            </label>
            <button
              onClick={handleRunAllocation}
              disabled={loading}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-teal-600 hover:bg-teal-700 text-white text-xs font-medium disabled:opacity-60"
            >
              <Cpu className="w-3.5 h-3.5" />
              {loading ? "Calculating..." : "Calculate Shift Allocation"}
            </button>
          </div>
        )}
      </div>

      {msg && <div className="p-3 rounded bg-slate-100 border border-slate-300 text-xs">{sanitizeDisplayText(msg)}</div>}

      {hasRole("administrator", "fleet_manager") && (
        <form onSubmit={handleShiftAutoSetup} className="bg-white p-4 rounded-lg border border-teal-200 grid grid-cols-1 md:grid-cols-4 gap-3 text-xs items-end">
          <div>
            <label className="block font-semibold text-navy-900 mb-1">Trucks Working Today</label>
            <input
              type="number"
              min={1}
              required
              value={activeTruckCount}
              onChange={(e) => setActiveTruckCount(Number(e.target.value))}
              className="w-full border border-slate-300 p-2 rounded"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block font-semibold text-navy-900 mb-1">Today's Starting Location</label>
            <select
              value={defaultNodeId}
              onChange={(e) => setDefaultNodeId(e.target.value)}
              className="w-full border border-slate-300 p-2 rounded bg-white"
            >
              {nodes.map((n) => (
                <option key={n.id} value={n.id}>{n.node_code} — {n.name}</option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            disabled={loading}
            className="bg-navy-900 hover:bg-navy-800 text-white py-2 px-4 rounded font-semibold"
          >
            Start Shift & Auto-Allocate
          </button>
        </form>
      )}

      {run && (
        <div className="bg-white rounded-lg border border-slate-200 p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div className="flex items-center gap-3 text-xs">
              <span className="font-bold text-navy-900">Run #{run.id}</span>
              <StatusBadge value={run.status} />
              <StatusBadge value={run.approval_status} />
              <span className="text-slate-500">Mode: {formatLabel(run.solver_used)}</span>
              <span className="text-slate-500">Duration: {run.execution_duration_ms} ms</span>
            </div>
            {run.approval_status === "Pending" && run.status === "completed" && hasRole("administrator", "fleet_manager", "dispatcher") && (
              <button
                onClick={handleApprove}
                className="flex items-center gap-1 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium"
              >
                <Check className="w-3.5 h-3.5" />
                Approve & Apply Dispatch
              </button>
            )}
          </div>

          {run.infeasibility_explanation && (
            <div className="p-3 rounded bg-red-50 border border-red-200 text-xs text-red-800">
              <strong>Constraint Notice:</strong> {sanitizeDisplayText(run.infeasibility_explanation)}
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="p-2.5">Truck</th>
                  <th className="p-2.5">Current Excavator</th>
                  <th className="p-2.5">Recommended Excavator</th>
                  <th className="p-2.5">Distance</th>
                  <th className="p-2.5">Est. Travel</th>
                  <th className="p-2.5">Est. Queue</th>
                  <th className="p-2.5">Est. Fuel</th>
                  <th className="p-2.5">Priority Score</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(run.recommendations || []).map((rec: any) => (
                  <tr key={rec.id}>
                    <td className="p-2.5 font-semibold">{rec.truck_code || rec.truck_id}</td>
                    <td className="p-2.5">{rec.previous_excavator_code || "None"}</td>
                    <td className="p-2.5 font-semibold text-teal-700">{rec.recommended_excavator_code || rec.recommended_excavator_id}</td>
                    <td className="p-2.5">{rec.distance_km} km</td>
                    <td className="p-2.5">{rec.estimated_travel_min} min</td>
                    <td className="p-2.5">{rec.estimated_queue_min} min</td>
                    <td className="p-2.5">{rec.estimated_fuel_liters} L (est)</td>
                    <td className="p-2.5">{rec.assignment_cost}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
