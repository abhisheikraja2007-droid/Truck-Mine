import React, { useEffect, useState } from "react";
import { Navigation } from "lucide-react";
import { apiRequest } from "../api/client";
import { sanitizeDisplayText } from "../utils/displayFormat";

export const RoutePlanning: React.FC = () => {
  const [nodes, setNodes] = useState<any[]>([]);
  const [trucks, setTrucks] = useState<any[]>([]);
  const [fromNode, setFromNode] = useState<number>(0);
  const [toNode, setToNode] = useState<number>(0);
  const [truckId, setTruckId] = useState<string>("");
  const [reserveInt, setReserveInt] = useState(true);
  const [result, setResult] = useState<any>(null);

  useEffect(() => {
    Promise.all([apiRequest<any[]>("/api/road-network/nodes"), apiRequest<any[]>("/api/trucks")]).then(
      ([n, t]) => {
        setNodes(n);
        setTrucks(t);
        if (n.length >= 2) {
          setFromNode(n[0].id);
          setToNode(n[n.length - 1].id);
        }
      }
    );
  }, []);

  const handlePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await apiRequest("/api/routes/optimize", {
      method: "POST",
      body: JSON.stringify({
        truck_id: truckId ? Number(truckId) : null,
        from_node_id: Number(fromNode),
        to_node_id: Number(toNode),
        reserve_intersections: reserveInt,
      }),
    });
    setResult(res);
  };

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-bold text-navy-900">Haul Route Planning</h2>
      <form onSubmit={handlePlan} className="bg-white p-4 rounded-lg border border-slate-200 grid grid-cols-1 md:grid-cols-5 gap-3 text-xs items-end">
        <div>
          <label className="block text-slate-600 mb-1">Origin Node</label>
          <select value={fromNode} onChange={(e) => setFromNode(Number(e.target.value))} className="w-full border p-2 rounded">
            {nodes.map((n) => <option key={n.id} value={n.id}>{n.node_code} - {n.name}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-slate-600 mb-1">Destination Node</label>
          <select value={toNode} onChange={(e) => setToNode(Number(e.target.value))} className="w-full border p-2 rounded">
            {nodes.map((n) => <option key={n.id} value={n.id}>{n.node_code} - {n.name}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-slate-600 mb-1">Truck (Optional)</label>
          <select value={truckId} onChange={(e) => setTruckId(e.target.value)} className="w-full border p-2 rounded">
            <option value="">None (Path preview only)</option>
            {trucks.map((t) => <option key={t.id} value={t.id}>{t.truck_code}</option>)}
          </select>
        </div>
        <label className="flex items-center gap-2 py-2">
          <input type="checkbox" checked={reserveInt} onChange={(e) => setReserveInt(e.target.checked)} />
          <span>Reserve Intersections</span>
        </label>
        <button type="submit" className="flex items-center justify-center gap-1.5 bg-teal-600 hover:bg-teal-700 text-white py-2 px-4 rounded font-medium">
          <Navigation className="w-3.5 h-3.5" />
          Calculate Route
        </button>
      </form>

      {result && (
        <div className="bg-white p-4 rounded-lg border border-slate-200 space-y-2 text-xs">
          <div className="font-semibold text-navy-900">
            Status: {result.reachable ? "Feasible Route Found" : "Unreachable"}
          </div>
          <p className="text-slate-600">{sanitizeDisplayText(result.reason)}</p>
          {result.reachable && (
            <div className="grid grid-cols-3 gap-3 pt-2">
              <div className="p-2.5 bg-slate-50 rounded border">Distance: <strong>{result.total_distance_km} km</strong></div>
              <div className="p-2.5 bg-slate-50 rounded border">Est. Travel: <strong>{result.estimated_travel_min} min</strong></div>
              <div className="p-2.5 bg-slate-50 rounded border">Congestion Penalty: <strong>{result.congestion_penalty_min} min</strong></div>
            </div>
          )}
          {result.node_path?.length > 0 && (
            <div className="pt-2">Node Sequence: <code>{result.node_path.join(" → ")}</code></div>
          )}
        </div>
      )}
    </div>
  );
};
