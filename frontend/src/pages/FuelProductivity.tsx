import React, { useEffect, useState } from "react";
import { apiRequest } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { formatLabel } from "../utils/displayFormat";

export const FuelProductivity: React.FC = () => {
  const [fuelRecords, setFuelRecords] = useState<any[]>([]);

  useEffect(() => {
    apiRequest<any[]>("/api/analytics/fuel").then(setFuelRecords);
  }, []);

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-bold text-navy-900">Fuel &amp; Haulage Productivity</h2>
        <p className="text-xs text-slate-500">
          Values marked <code>Estimated</code> are calculated from equipment-specific fuel models when live telemetry is unavailable.
        </p>
      </div>

      <div className="bg-white rounded-lg border border-slate-200 overflow-x-auto">
        <table className="w-full text-xs text-left">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="p-3">Truck</th>
              <th className="p-3">Activity</th>
              <th className="p-3">Duration (min)</th>
              <th className="p-3">Fuel (L)</th>
              <th className="p-3">Measurement Type</th>
              <th className="p-3">Record Source</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {fuelRecords.map((r) => (
              <tr key={r.id}>
                <td className="p-3 font-semibold">{r.truck_code}</td>
                <td className="p-3">{formatLabel(r.activity_type)}</td>
                <td className="p-3">{r.duration_min} min</td>
                <td className="p-3 font-medium">{r.fuel_liters} L</td>
                <td className="p-3">{r.is_estimated ? "Estimated" : "Measured"}</td>
                <td className="p-3"><StatusBadge value={r.data_origin} /></td>
              </tr>
            ))}
            {fuelRecords.length === 0 && (
              <tr><td colSpan={6} className="p-4 text-center text-slate-400">No fuel records recorded yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
