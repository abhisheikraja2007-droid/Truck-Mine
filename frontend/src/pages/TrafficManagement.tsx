import React, { useEffect, useState } from "react";
import { apiRequest } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { useAuth } from "../context/AuthContext";
import { formatLabel, sanitizeDisplayText } from "../utils/displayFormat";

export const TrafficManagement: React.FC = () => {
  const { hasRole } = useAuth();
  const [edges, setEdges] = useState<any[]>([]);
  const [reservations, setReservations] = useState<any[]>([]);
  const [disclaimer, setDisclaimer] = useState("");

  const loadData = async () => {
    const [e, intRes] = await Promise.all([
      apiRequest<any[]>("/api/road-network/edges"),
      apiRequest<any>("/api/intersections"),
    ]);
    setEdges(e);
    setReservations(intRes.reservations || []);
    setDisclaimer(intRes.safety_disclaimer || "");
  };

  useEffect(() => {
    loadData();
  }, []);

  const toggleRoad = async (edge: any) => {
    await apiRequest(`/api/road-network/edges/${edge.id}`, {
      method: "PUT",
      body: JSON.stringify({ is_available: !edge.is_available, is_restricted: edge.is_available }),
    });
    await loadData();
  };

  return (
    <div className="space-y-6">
      <h2 className="text-lg font-bold text-navy-900">Traffic &amp; Intersection Control</h2>

      {disclaimer && (
        <div className="p-3 rounded bg-amber-50 border border-amber-200 text-xs text-amber-900">
          <strong>Safety Notice:</strong> {sanitizeDisplayText(disclaimer)}
        </div>
      )}

      <div className="bg-white rounded-lg border border-slate-200 overflow-x-auto">
        <div className="p-3 border-b border-slate-200 font-semibold text-xs text-navy-900">Road Segments</div>
        <table className="w-full text-xs text-left">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="p-2.5">Code</th>
              <th className="p-2.5">Segment Name</th>
              <th className="p-2.5">Distance</th>
              <th className="p-2.5">Speed (Cur/Max)</th>
              <th className="p-2.5">Congestion</th>
              <th className="p-2.5">Status</th>
              <th className="p-2.5">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {edges.map((ed) => (
              <tr key={ed.id}>
                <td className="p-2.5 font-semibold">{ed.edge_code}</td>
                <td className="p-2.5">{ed.name}</td>
                <td className="p-2.5">{ed.distance_km} km</td>
                <td className="p-2.5">{ed.current_speed_kmh} / {ed.max_speed_kmh} km/h</td>
                <td className="p-2.5">{Math.round(ed.congestion_level * 100)}%</td>
                <td className="p-2.5">
                  <StatusBadge value={ed.is_available && !ed.is_restricted ? "Operational" : "Breakdown"} />
                </td>
                <td className="p-2.5">
                  {hasRole("administrator", "fleet_manager", "dispatcher") && (
                    <button
                      onClick={() => toggleRoad(ed)}
                      className="px-2.5 py-1 rounded border border-slate-300 hover:bg-slate-100 text-xs"
                    >
                      {ed.is_available ? "Close Road" : "Reopen Road"}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="bg-white rounded-lg border border-slate-200 overflow-x-auto">
        <div className="p-3 border-b border-slate-200 font-semibold text-xs text-navy-900">Intersection Passage Reservations</div>
        <table className="w-full text-xs text-left">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="p-2.5">Intersection Node</th>
              <th className="p-2.5">Truck ID</th>
              <th className="p-2.5">Direction</th>
              <th className="p-2.5">Est. Arrival</th>
              <th className="p-2.5">Delay (s)</th>
              <th className="p-2.5">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {reservations.map((r) => (
              <tr key={r.id}>
                <td className="p-2.5">Node #{r.node_id}</td>
                <td className="p-2.5">Truck #{r.truck_id}</td>
                <td className="p-2.5">{formatLabel(r.movement_direction)}</td>
                <td className="p-2.5">{new Date(r.estimated_arrival).toLocaleTimeString()}</td>
                <td className="p-2.5">{r.waiting_delay_sec}s</td>
                <td className="p-2.5"><StatusBadge value={r.status} /></td>
              </tr>
            ))}
            {reservations.length === 0 && (
              <tr><td colSpan={6} className="p-4 text-center text-slate-400">No active intersection reservations.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
