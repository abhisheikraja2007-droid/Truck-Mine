import React, { useEffect, useState } from "react";
import { Plus, Upload } from "lucide-react";
import { apiRequest } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { useAuth } from "../context/AuthContext";
import { sanitizeDisplayText } from "../utils/displayFormat";

export const TruckManagement: React.FC = () => {
  const { hasRole } = useAuth();
  const [trucks, setTrucks] = useState<any[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [form, setForm] = useState({
    truck_code: "",
    name: "",
    payload_capacity_tonnes: 150,
    max_speed_kmh: 45,
    latitude: -23.51,
    longitude: 118.615,
    current_location: "Dispatch Yard",
  });

  const loadTrucks = async () => {
    const data = await apiRequest("/api/trucks");
    setTrucks(data);
  };

  useEffect(() => {
    loadTrucks();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest("/api/trucks", { method: "POST", body: JSON.stringify(form) });
      setShowCreate(false);
      setMsg("Truck created successfully.");
      await loadTrucks();
    } catch (err: any) {
      setMsg(err.message);
    }
  };

  const handleStatusChange = async (id: number, status: string) => {
    try {
      if (status === "Breakdown") {
        const tr = trucks.find((t) => t.id === id);
        await apiRequest("/api/events", {
          method: "POST",
          body: JSON.stringify({
            event_type: "truck_breakdown",
            title: `Breakdown reported on ${tr?.truck_code || `Truck #${id}`}`,
            truck_ids: [id],
            trigger_optimization: true,
          }),
        });
        setMsg(`Breakdown reported on ${tr?.truck_code || id} — dispatch recalculation triggered.`);
      } else {
        await apiRequest(`/api/trucks/${id}`, { method: "PUT", body: JSON.stringify({ status }) });
      }
      await loadTrucks();
    } catch (err: any) {
      setMsg(err.message);
    }
  };

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    try {
      const res = await apiRequest("/api/imports/trucks", { method: "POST", body: fd });
      setMsg(`CSV Import: ${res.imported_count} imported, ${res.skipped_count} skipped.`);
      await loadTrucks();
    } catch (err: any) {
      setMsg(err.message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold text-navy-900">Haul Truck Fleet</h2>
        {hasRole("administrator", "fleet_manager") && (
          <div className="flex items-center gap-2">
            <label className="cursor-pointer flex items-center gap-1.5 px-3 py-1.5 rounded bg-white border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50">
              <Upload className="w-3.5 h-3.5" />
              <span>Import CSV</span>
              <input type="file" accept=".csv" className="hidden" onChange={handleCsvUpload} />
            </label>
            <button
              onClick={() => setShowCreate(!showCreate)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-teal-600 hover:bg-teal-700 text-white text-xs font-medium"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Truck
            </button>
          </div>
        )}
      </div>

      {msg && <div className="p-3 rounded bg-slate-100 border border-slate-300 text-xs">{msg}</div>}

      {showCreate && (
        <form onSubmit={handleCreate} className="bg-white p-4 rounded-lg border border-slate-200 grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          <input required placeholder="Code (e.g. TRK-201)" value={form.truck_code} onChange={(e) => setForm({ ...form, truck_code: e.target.value })} className="border p-2 rounded" />
          <input required placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="border p-2 rounded" />
          <input required type="number" placeholder="Payload (t)" value={form.payload_capacity_tonnes} onChange={(e) => setForm({ ...form, payload_capacity_tonnes: Number(e.target.value) })} className="border p-2 rounded" />
          <input required type="number" placeholder="Max Speed (km/h)" value={form.max_speed_kmh} onChange={(e) => setForm({ ...form, max_speed_kmh: Number(e.target.value) })} className="border p-2 rounded" />
          <input required type="number" step="0.0001" placeholder="Latitude" value={form.latitude} onChange={(e) => setForm({ ...form, latitude: Number(e.target.value) })} className="border p-2 rounded" />
          <input required type="number" step="0.0001" placeholder="Longitude" value={form.longitude} onChange={(e) => setForm({ ...form, longitude: Number(e.target.value) })} className="border p-2 rounded" />
          <input placeholder="Location" value={form.current_location} onChange={(e) => setForm({ ...form, current_location: e.target.value })} className="border p-2 rounded" />
          <button type="submit" className="bg-navy-900 text-white rounded px-4 py-2 font-medium">Save Truck</button>
        </form>
      )}

      <div className="bg-white rounded-lg border border-slate-200 overflow-x-auto">
        <table className="w-full text-xs text-left">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="p-3">Code</th>
              <th className="p-3">Name</th>
              <th className="p-3">Payload</th>
              <th className="p-3">Max Speed</th>
              <th className="p-3">Location</th>
              <th className="p-3">Assigned Shovel</th>
              <th className="p-3">Record Source</th>
              <th className="p-3">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {trucks.map((t) => (
              <tr key={t.id} className="hover:bg-slate-50">
                <td className="p-3 font-semibold text-navy-900">{t.truck_code}</td>
                <td className="p-3">{sanitizeDisplayText(t.name)}</td>
                <td className="p-3">{t.payload_capacity_tonnes} t</td>
                <td className="p-3">{t.max_speed_kmh} km/h</td>
                <td className="p-3">{t.current_location}</td>
                <td className="p-3">{t.assigned_excavator_id ?? "Unassigned"}</td>
                <td className="p-3"><StatusBadge value={t.data_origin} /></td>
                <td className="p-3">
                  {hasRole("administrator", "fleet_manager", "dispatcher") ? (
                    <select
                      value={t.status}
                      onChange={(e) => handleStatusChange(t.id, e.target.value)}
                      className="border border-slate-300 rounded px-2 py-1 text-xs bg-white"
                    >
                      {["Available", "Assigned", "Traveling to excavator", "Loading", "Traveling to dump site", "Dumping", "Idle", "Under maintenance", "Breakdown", "Offline"].map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  ) : (
                    <StatusBadge value={t.status} />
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
