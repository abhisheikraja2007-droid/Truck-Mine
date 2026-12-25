import React, { useEffect, useState } from "react";
import { Save } from "lucide-react";
import { apiRequest } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { formatLabel, sanitizeDisplayText } from "../utils/displayFormat";

export const CalibrationSettings: React.FC = () => {
  const { hasRole } = useAuth();
  const [versions, setVersions] = useState<any[]>([]);
  const [form, setForm] = useState({
    name: "Site-Calibrated Weights",
    alpha_travel_time: 0.25,
    beta_waiting_time: 0.25,
    gamma_fuel: 0.15,
    lambda_reassignment: 0.20,
    mu_congestion: 0.15,
    max_acceptable_waiting_min: 15,
    optimization_timeout_sec: 15,
    reallocation_expansion_limit: 5,
    congestion_threshold: 0.75,
    event_cooldown_sec: 30,
    notes: "",
  });
  const [msg, setMsg] = useState<string | null>(null);

  const loadSettings = async () => {
    const res = await apiRequest<any>("/api/settings/optimization");
    if (res.active) {
      setForm({
        name: sanitizeDisplayText(res.active.name),
        alpha_travel_time: res.active.alpha_travel_time,
        beta_waiting_time: res.active.beta_waiting_time,
        gamma_fuel: res.active.gamma_fuel,
        lambda_reassignment: res.active.lambda_reassignment,
        mu_congestion: res.active.mu_congestion,
        max_acceptable_waiting_min: res.active.max_acceptable_waiting_min,
        optimization_timeout_sec: res.active.optimization_timeout_sec,
        reallocation_expansion_limit: res.active.reallocation_expansion_limit,
        congestion_threshold: res.active.congestion_threshold,
        event_cooldown_sec: res.active.event_cooldown_sec,
        notes: res.active.notes || "",
      });
    }
    setVersions(res.versions || []);
  };

  useEffect(() => {
    loadSettings();
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest("/api/settings/optimization", {
        method: "PUT",
        body: JSON.stringify(form),
      });
      setMsg("New parameter version saved and activated.");
      await loadSettings();
    } catch (err: any) {
      setMsg(err.message);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-navy-900">Dispatch Priority Weights</h2>
        <p className="text-xs text-slate-500">
          Configure relative priority across travel time, shovel queue wait, fuel burn, assignment stability, and haul-road congestion.
        </p>
      </div>

      {msg && <div className="p-3 rounded bg-teal-50 border border-teal-200 text-xs">{msg}</div>}

      <form onSubmit={handleSave} className="bg-white p-5 rounded-lg border border-slate-200 grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
        <div className="col-span-2">
          <label className="block text-slate-600 mb-1">Configuration Name</label>
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="w-full border p-2 rounded" />
        </div>
        <div>
          <label className="block text-slate-600 mb-1">α (Travel Time)</label>
          <input type="number" step="0.01" value={form.alpha_travel_time} onChange={(e) => setForm({ ...form, alpha_travel_time: Number(e.target.value) })} className="w-full border p-2 rounded" />
        </div>
        <div>
          <label className="block text-slate-600 mb-1">β (Waiting Time)</label>
          <input type="number" step="0.01" value={form.beta_waiting_time} onChange={(e) => setForm({ ...form, beta_waiting_time: Number(e.target.value) })} className="w-full border p-2 rounded" />
        </div>
        <div>
          <label className="block text-slate-600 mb-1">γ (Fuel)</label>
          <input type="number" step="0.01" value={form.gamma_fuel} onChange={(e) => setForm({ ...form, gamma_fuel: Number(e.target.value) })} className="w-full border p-2 rounded" />
        </div>
        <div>
          <label className="block text-slate-600 mb-1">λ (Reassignment Penalty)</label>
          <input type="number" step="0.01" value={form.lambda_reassignment} onChange={(e) => setForm({ ...form, lambda_reassignment: Number(e.target.value) })} className="w-full border p-2 rounded" />
        </div>
        <div>
          <label className="block text-slate-600 mb-1">μ (Congestion)</label>
          <input type="number" step="0.01" value={form.mu_congestion} onChange={(e) => setForm({ ...form, mu_congestion: Number(e.target.value) })} className="w-full border p-2 rounded" />
        </div>
        <div>
          <label className="block text-slate-600 mb-1">Max Acceptable Wait (min)</label>
          <input type="number" step="1" value={form.max_acceptable_waiting_min} onChange={(e) => setForm({ ...form, max_acceptable_waiting_min: Number(e.target.value) })} className="w-full border p-2 rounded" />
        </div>
        {hasRole("administrator", "fleet_manager") && (
          <div className="col-span-2 md:col-span-4">
            <button type="submit" className="flex items-center gap-1.5 px-4 py-2 rounded bg-teal-600 hover:bg-teal-700 text-white font-medium">
              <Save className="w-3.5 h-3.5" />
              Approve & Save Parameter Version
            </button>
          </div>
        )}
      </form>

      <div className="bg-white rounded-lg border border-slate-200 overflow-x-auto">
        <div className="p-3 border-b border-slate-200 font-semibold text-xs text-navy-900">Parameter Version History</div>
        <table className="w-full text-xs text-left">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="p-2.5">Ver</th>
              <th className="p-2.5">Name</th>
              <th className="p-2.5">α / β / γ / λ / μ</th>
              <th className="p-2.5">Approved By</th>
              <th className="p-2.5">Active</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {versions.map((v) => (
              <tr key={v.id}>
                <td className="p-2.5 font-semibold">v{v.version}</td>
                <td className="p-2.5">{sanitizeDisplayText(v.name)}</td>
                <td className="p-2.5">
                  {v.alpha_travel_time} / {v.beta_waiting_time} / {v.gamma_fuel} / {v.lambda_reassignment} / {v.mu_congestion}
                </td>
                <td className="p-2.5">{formatLabel(v.approved_by)}</td>
                <td className="p-2.5">{v.is_active ? "Active" : "Archived"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
