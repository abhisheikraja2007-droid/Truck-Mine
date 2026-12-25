import React, { useEffect, useState } from "react";
import { Download, Play } from "lucide-react";
import { apiRequest, downloadFile } from "../api/client";

export const ReportsPage: React.FC = () => {
  const [excavators, setExcavators] = useState<any[]>([]);
  const [selectedExcId, setSelectedExcId] = useState<string>("");
  const [benchmark, setBenchmark] = useState<any>(null);

  useEffect(() => {
    apiRequest<any[]>("/api/excavators").then((ex) => {
      setExcavators(ex);
      if (ex.length > 0) setSelectedExcId(String(ex[0].id));
    });
  }, []);

  const runBenchmark = async () => {
    if (!selectedExcId) return;
    const res = await apiRequest("/api/calibration/benchmark", {
      method: "POST",
      body: JSON.stringify({ disrupted_excavator_ids: [Number(selectedExcId)] }),
    });
    setBenchmark(res);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold text-navy-900">Shift Reports &amp; Strategy Comparison</h2>
        <div className="flex items-center gap-2">
          <button
            onClick={() => downloadFile("/api/reports/export/csv", "fleet_performance_report.csv")}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-white border border-slate-300 hover:bg-slate-50 text-xs font-medium"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            onClick={() => downloadFile("/api/reports/export/pdf", "fleet_performance_report.pdf")}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-navy-900 hover:bg-navy-800 text-white text-xs font-medium"
          >
            <Download className="w-3.5 h-3.5" />
            Export PDF
          </button>
        </div>
      </div>

      <div className="bg-white p-5 rounded-lg border border-slate-200 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-navy-900">
            Dispatch Strategy Comparison: Full-Fleet Reset vs. Stability-Preserving Dispatch
          </h3>
          <p className="text-xs text-slate-500">
            Evaluates both dispatch strategies on the active fleet and road network without modifying current assignments.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <select
            value={selectedExcId}
            onChange={(e) => setSelectedExcId(e.target.value)}
            className="border border-slate-300 rounded px-3 py-1.5 text-xs"
          >
            {excavators.map((e) => (
              <option key={e.id} value={e.id}>Evaluate outage on {e.excavator_code}</option>
            ))}
          </select>
          <button
            onClick={runBenchmark}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-teal-600 hover:bg-teal-700 text-white text-xs font-medium"
          >
            <Play className="w-3.5 h-3.5" />
            Run Comparison
          </button>
        </div>

        {benchmark && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs pt-2">
            {[
              ["A. Full-Fleet Reset", benchmark.baseline_method],
              ["B. Stability-Preserving Dispatch", benchmark.safr_method],
            ].map(([title, m]: any) => (
              <div key={title} className="p-4 rounded bg-slate-50 border border-slate-200 space-y-1.5">
                <div className="font-bold text-navy-900">{title}</div>
                <div>Feasible: <strong>{m.feasible ? "Yes" : "No"}</strong></div>
                <div>Assignment Changes: <strong>{m.assignment_changes}</strong></div>
                <div>Total Travel Time: <strong>{m.total_travel_min} min</strong></div>
                <div>Total Waiting Time: <strong>{m.total_waiting_min} min</strong></div>
                <div>Est. Fuel: <strong>{m.total_fuel_liters} L</strong></div>
                <div>Execution Time: <strong>{m.execution_ms} ms</strong></div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
