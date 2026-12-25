import React, { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { apiRequest } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { useAuth } from "../context/AuthContext";
import { formatLabel, sanitizeDisplayText } from "../utils/displayFormat";

export const DisruptionCenter: React.FC = () => {
  const { hasRole } = useAuth();
  const [events, setEvents] = useState<any[]>([]);
  const [trucks, setTrucks] = useState<any[]>([]);
  const [excavators, setExcavators] = useState<any[]>([]);
  const [edges, setEdges] = useState<any[]>([]);
  const [eventType, setEventType] = useState("excavator_breakdown");
  const [title, setTitle] = useState("");
  const [targetId, setTargetId] = useState<string>("");
  const [msg, setMsg] = useState<string | null>(null);

  const loadData = async () => {
    const [ev, tr, ex, ed] = await Promise.all([
      apiRequest<any[]>("/api/events"),
      apiRequest<any[]>("/api/trucks"),
      apiRequest<any[]>("/api/excavators"),
      apiRequest<any[]>("/api/road-network/edges"),
    ]);
    setEvents(ev);
    setTrucks(tr);
    setExcavators(ex);
    setEdges(ed);
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleReportEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    let truckIds: number[] = [];
    let excavatorIds: number[] = [];
    let roadEdgeIds: number[] = [];

    if (eventType === "truck_breakdown" && targetId) {
      truckIds = [Number(targetId)];
    } else if (eventType === "excavator_breakdown" && targetId) {
      excavatorIds = [Number(targetId)];
    } else if ((eventType === "road_closure" || eventType === "major_congestion") && targetId) {
      roadEdgeIds = [Number(targetId)];
    } else if (eventType === "equipment_available" && targetId) {
      if (targetId.startsWith("truck:")) {
        truckIds = [Number(targetId.replace("truck:", ""))];
      } else if (targetId.startsWith("exc:")) {
        excavatorIds = [Number(targetId.replace("exc:", ""))];
      }
    }

    const body: any = {
      event_type: eventType,
      title: title || `Operational incident: ${formatLabel(eventType)}`,
      trigger_optimization: true,
      truck_ids: truckIds,
      excavator_ids: excavatorIds,
      road_edge_ids: roadEdgeIds,
    };
    try {
      const res = await apiRequest("/api/events", { method: "POST", body: JSON.stringify(body) });
      setMsg(res.deduplicated ? sanitizeDisplayText(res.message) : `Incident logged. Dispatch Run #${res.optimization_run_id} generated.`);
      setTitle("");
      await loadData();
    } catch (err: any) {
      setMsg(err.message);
    }
  };

  const handleResolve = async (id: number) => {
    await apiRequest(`/api/events/${id}/resolve`, { method: "POST" });
    await loadData();
  };

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-bold text-navy-900">Incident &amp; Disruption Center</h2>

      {hasRole("administrator", "fleet_manager", "dispatcher") && (
        <form onSubmit={handleReportEvent} className="bg-white p-4 rounded-lg border border-slate-200 grid grid-cols-1 md:grid-cols-4 gap-3 text-xs items-end">
          <div>
            <label className="block text-slate-600 mb-1">Event Type</label>
            <select value={eventType} onChange={(e) => { setEventType(e.target.value); setTargetId(""); }} className="w-full border p-2 rounded">
              <option value="excavator_breakdown">Excavator Breakdown</option>
              <option value="truck_breakdown">Truck Breakdown</option>
              <option value="road_closure">Road Closure</option>
              <option value="major_congestion">Major Congestion</option>
              <option value="equipment_available">Equipment Available</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-600 mb-1">Affected Equipment / Road</label>
            <select value={targetId} onChange={(e) => setTargetId(e.target.value)} className="w-full border p-2 rounded">
              <option value="">Select target...</option>
              {eventType === "truck_breakdown" && trucks.map((t) => <option key={t.id} value={t.id}>{t.truck_code}</option>)}
              {eventType === "excavator_breakdown" && excavators.map((ex) => <option key={ex.id} value={ex.id}>{ex.excavator_code}</option>)}
              {(eventType === "road_closure" || eventType === "major_congestion") && edges.map((ed) => <option key={ed.id} value={ed.id}>{ed.edge_code} - {ed.name}</option>)}
              {eventType === "equipment_available" && (
                <>
                  <optgroup label="Trucks">
                    {trucks.map((t) => (
                      <option key={`t-${t.id}`} value={`truck:${t.id}`}>
                        {t.truck_code} ({t.status})
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Excavators">
                    {excavators.map((ex) => (
                      <option key={`e-${ex.id}`} value={`exc:${ex.id}`}>
                        {ex.excavator_code} ({ex.status})
                      </option>
                    ))}
                  </optgroup>
                </>
              )}
            </select>
          </div>
          <div>
            <label className="block text-slate-600 mb-1">Description</label>
            <input required placeholder="Event summary..." value={title} onChange={(e) => setTitle(e.target.value)} className="w-full border p-2 rounded" />
          </div>
          <button type="submit" className="flex items-center justify-center gap-1.5 bg-red-600 hover:bg-red-700 text-white py-2 px-4 rounded font-medium">
            <AlertTriangle className="w-3.5 h-3.5" />
            Log Incident &amp; Recalculate
          </button>
        </form>
      )}

      {msg && <div className="p-3 rounded bg-slate-100 border border-slate-300 text-xs">{sanitizeDisplayText(msg)}</div>}

      <div className="bg-white rounded-lg border border-slate-200 overflow-x-auto">
        <table className="w-full text-xs text-left">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="p-3">ID</th>
              <th className="p-3">Category</th>
              <th className="p-3">Severity</th>
              <th className="p-3">Summary</th>
              <th className="p-3">Dispatch Run</th>
              <th className="p-3">Status</th>
              <th className="p-3">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {events.map((ev) => (
              <tr key={ev.id}>
                <td className="p-3 font-semibold">#{ev.id}</td>
                <td className="p-3">{formatLabel(ev.event_type)}</td>
                <td className="p-3"><StatusBadge value={ev.severity} /></td>
                <td className="p-3">{sanitizeDisplayText(ev.title)}</td>
                <td className="p-3">{ev.optimization_run_id ? `Run #${ev.optimization_run_id}` : "-"}</td>
                <td className="p-3"><StatusBadge value={ev.status} /></td>
                <td className="p-3">
                  {ev.status === "Active" && hasRole("administrator", "fleet_manager", "dispatcher") && (
                    <button onClick={() => handleResolve(ev.id)} className="px-2 py-1 rounded border border-slate-300 hover:bg-slate-100">
                      Resolve
                    </button>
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
