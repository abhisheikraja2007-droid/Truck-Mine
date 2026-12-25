import React, { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { apiRequest } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { useAuth } from "../context/AuthContext";
import { sanitizeDisplayText } from "../utils/displayFormat";

export const ExcavatorManagement: React.FC = () => {
  const { hasRole } = useAuth();
  const [excavators, setExcavators] = useState<any[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [form, setForm] = useState({
    excavator_code: "",
    name: "",
    loading_capacity_tonnes: 220,
    loading_rate_tonnes_per_min: 48,
    latitude: -23.505,
    longitude: 118.62,
    location_name: "North Pit",
    max_queue_capacity: 5,
  });

  const loadExcavators = async () => {
    const data = await apiRequest("/api/excavators");
    setExcavators(data);
  };

  useEffect(() => {
    loadExcavators();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest("/api/excavators", { method: "POST", body: JSON.stringify(form) });
      setShowCreate(false);
      setMsg("Excavator created.");
      await loadExcavators();
    } catch (err: any) {
      setMsg(err.message);
    }
  };

  const handleStatusChange = async (id: number, status: string) => {
    try {
      if (status === "Breakdown") {
        const ex = excavators.find((e) => e.id === id);
        await apiRequest("/api/events", {
          method: "POST",
          body: JSON.stringify({
            event_type: "excavator_breakdown",
            title: `Breakdown reported on ${ex?.excavator_code || `Excavator #${id}`}`,
            excavator_ids: [id],
            trigger_optimization: true,
          }),
        });
        setMsg(`Breakdown reported on ${ex?.excavator_code || id} — dispatch recalculation triggered.`);
      } else {
        await apiRequest(`/api/excavators/${id}`, { method: "PUT", body: JSON.stringify({ status }) });
      }
      await loadExcavators();
    } catch (err: any) {
      setMsg(err.message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-bold text-navy-900">Excavator &amp; Shovel Fleet</h2>
        {hasRole("administrator", "fleet_manager") && (
          <button
            onClick={() => setShowCreate(!showCreate)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-teal-600 hover:bg-teal-700 text-white text-xs font-medium"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Excavator
          </button>
        )}
      </div>

      {msg && <div className="p-3 rounded bg-slate-100 border border-slate-300 text-xs">{msg}</div>}

      {showCreate && (
        <form onSubmit={handleCreate} className="bg-white p-4 rounded-lg border border-slate-200 grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          <input required placeholder="Code (e.g. EX-04)" value={form.excavator_code} onChange={(e) => setForm({ ...form, excavator_code: e.target.value })} className="border p-2 rounded" />
          <input required placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="border p-2 rounded" />
          <input required type="number" placeholder="Max Truck Capacity (t)" value={form.loading_capacity_tonnes} onChange={(e) => setForm({ ...form, loading_capacity_tonnes: Number(e.target.value) })} className="border p-2 rounded" />
          <input required type="number" placeholder="Rate (t/min)" value={form.loading_rate_tonnes_per_min} onChange={(e) => setForm({ ...form, loading_rate_tonnes_per_min: Number(e.target.value) })} className="border p-2 rounded" />
          <input required placeholder="Location Name" value={form.location_name} onChange={(e) => setForm({ ...form, location_name: e.target.value })} className="border p-2 rounded" />
          <input required type="number" placeholder="Max Queue" value={form.max_queue_capacity} onChange={(e) => setForm({ ...form, max_queue_capacity: Number(e.target.value) })} className="border p-2 rounded" />
          <button type="submit" className="bg-navy-900 text-white rounded px-4 py-2 font-medium col-span-2">Save Excavator</button>
        </form>
      )}

      <div className="bg-white rounded-lg border border-slate-200 overflow-x-auto">
        <table className="w-full text-xs text-left">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="p-3">Code</th>
              <th className="p-3">Name</th>
              <th className="p-3">Capacity / Rate</th>
              <th className="p-3">Location</th>
              <th className="p-3">Assigned Queue</th>
              <th className="p-3">Est. Wait</th>
              <th className="p-3">Record Source</th>
              <th className="p-3">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {excavators.map((exc) => (
              <tr key={exc.id} className="hover:bg-slate-50">
                <td className="p-3 font-semibold text-navy-900">{exc.excavator_code}</td>
                <td className="p-3">{sanitizeDisplayText(exc.name)}</td>
                <td className="p-3">{exc.loading_capacity_tonnes}t • {exc.loading_rate_tonnes_per_min} t/min</td>
                <td className="p-3">{exc.location_name}</td>
                <td className="p-3">{exc.assigned_truck_count} / {exc.max_queue_capacity}</td>
                <td className="p-3">{exc.estimated_waiting_min} min</td>
                <td className="p-3"><StatusBadge value={exc.data_origin} /></td>
                <td className="p-3">
                  {hasRole("administrator", "fleet_manager", "dispatcher") ? (
                    <select
                      value={exc.status}
                      onChange={(e) => handleStatusChange(exc.id, e.target.value)}
                      className="border border-slate-300 rounded px-2 py-1 text-xs bg-white"
                    >
                      {["Operational", "Busy", "Idle", "Under maintenance", "Breakdown", "Offline"].map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  ) : (
                    <StatusBadge value={exc.status} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
