import React, { useEffect, useState } from "react";
import { ArrowRight, Check, GitBranch, RefreshCw, ShieldCheck, X } from "lucide-react";
import { apiRequest } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { useAuth } from "../context/AuthContext";
import { useWebSocket } from "../context/WebSocketContext";
import { formatLabel, sanitizeDisplayText } from "../utils/displayFormat";

export const DynamicReallocation: React.FC = () => {
  const { hasRole } = useAuth();
  const { subscribe } = useWebSocket();
  const [runs, setRuns] = useState<any[]>([]);
  const [selectedRun, setSelectedRun] = useState<any>(null);
  const [excavators, setExcavators] = useState<any[]>([]);
  const [disruptedExcId, setDisruptedExcId] = useState<string>("");
  const [autoApply, setAutoApply] = useState<boolean>(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadData = async () => {
    const [rList, eList] = await Promise.all([
      apiRequest<any[]>("/api/reallocation/runs"),
      apiRequest<any[]>("/api/excavators"),
    ]);
    setRuns(rList);
    setExcavators(eList);
    const safr = rList.find((r) => r.run_type === "safr_reallocation") || rList[0];
    if (safr) setSelectedRun(safr);
  };

  useEffect(() => {
    loadData();
    return subscribe((msg) => {
      if (
        msg.type === "reallocation_auto_applied" ||
        msg.type === "reallocation_approved" ||
        msg.type === "reallocation_infeasible" ||
        msg.type === "reallocation_no_improvement" ||
        msg.type === "operational_event"
      ) {
        loadData();
      }
    });
  }, [subscribe]);

  const handleTriggerSafr = async (forceExpand = false) => {
    setLoading(true);
    setMsg(null);
    try {
      const payload = {
        disrupted_excavator_ids: disruptedExcId ? [Number(disruptedExcId)] : [],
        disrupted_truck_ids: [],
        blocked_edge_ids: [],
        force_expand: forceExpand,
        auto_apply: autoApply,
      };
      const res = await apiRequest("/api/reallocation/trigger", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setSelectedRun(res);
      await loadData();
      const statusLabel = res.approval_status === "Pending" ? "Pending dispatcher approval" : res.approval_status;
      setMsg(`Dispatch Run #${res.id} (${statusLabel}) completed in ${res.execution_duration_ms} ms. Affected: ${res.affected_truck_ids.length}, Preserved: ${res.preserved_truck_ids.length}.`);
    } catch (err: any) {
      setMsg(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleDecision = async (decision: "approve" | "reject") => {
    if (!selectedRun) return;
    try {
      const res = await apiRequest(`/api/reallocation/${selectedRun.id}/${decision}`, {
        method: "POST",
        body: JSON.stringify({ notes: `Dispatcher ${decision}d via Dynamic Reallocation console` }),
      });
      setSelectedRun(res);
      await loadData();
      setMsg(`Reallocation Run #${res.id} ${res.approval_status}.`);
    } catch (err: any) {
      setMsg(err.message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-navy-900">
            Dispatch Reallocation
          </h2>
          <p className="text-xs text-slate-500">
            Disruption response: reassigns affected trucks while keeping unaffected haul cycles steady.
          </p>
        </div>
        {hasRole("administrator", "fleet_manager", "dispatcher") && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={disruptedExcId}
              onChange={(e) => setDisruptedExcId(e.target.value)}
              className="border border-slate-300 rounded px-2.5 py-1.5 text-xs bg-white"
            >
              <option value="">Auto-detect unavailable equipment</option>
              {excavators.map((e) => (
                <option key={e.id} value={e.id}>
                  Outage on {e.excavator_code} ({e.status})
                </option>
              ))}
            </select>
            <label className="flex items-center gap-1.5 text-xs text-slate-600 px-1.5">
              <input
                type="checkbox"
                checked={autoApply}
                onChange={(e) => setAutoApply(e.target.checked)}
              />
              <span>Auto-apply</span>
            </label>
            <button
              onClick={() => handleTriggerSafr(false)}
              disabled={loading}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-teal-600 hover:bg-teal-700 text-white text-xs font-medium"
            >
              <GitBranch className="w-3.5 h-3.5" />
              Recalculate Dispatch
            </button>
          </div>
        )}
      </div>

      {msg && <div className="p-3 rounded bg-slate-100 border border-slate-300 text-xs">{sanitizeDisplayText(msg)}</div>}

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-lg border border-slate-200 p-3 space-y-2">
          <h3 className="text-xs font-semibold text-slate-600 uppercase">Dispatch Runs</h3>
          <div className="space-y-1.5 max-h-[500px] overflow-y-auto">
            {runs.map((r) => (
              <button
                key={r.id}
                onClick={() => setSelectedRun(r)}
                className={`w-full text-left p-2.5 rounded border text-xs transition-colors ${
                  selectedRun?.id === r.id
                    ? "bg-teal-50 border-teal-400"
                    : "bg-slate-50 border-slate-200 hover:bg-slate-100"
                }`}
              >
                <div className="flex items-center justify-between font-semibold text-navy-900">
                  <span>Run #{r.id}</span>
                  <StatusBadge value={r.approval_status} />
                </div>
                <div className="text-slate-500 mt-1">
                  {formatLabel(r.run_type)} • Changed: {r.assignments_changed_count} • Preserved: {r.preserved_truck_ids?.length || 0}
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="lg:col-span-3 bg-white rounded-lg border border-slate-200 p-4 space-y-4">
          {!selectedRun ? (
            <div className="text-xs text-slate-400 py-8 text-center">Select or calculate a dispatch run to review recommendations.</div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">Affected Trucks</div>
                  <div className="text-lg font-bold text-amber-700">{selectedRun.affected_truck_ids?.length || 0}</div>
                </div>
                <div className="p-3 rounded bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">Preserved Trucks</div>
                  <div className="text-lg font-bold text-emerald-700">{selectedRun.preserved_truck_ids?.length || 0}</div>
                </div>
                <div className="p-3 rounded bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">Assignments Changed</div>
                  <div className="text-lg font-bold text-navy-900">{selectedRun.assignments_changed_count}</div>
                </div>
                <div className="p-3 rounded bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">Wait / Fuel Impact</div>
                  <div className="text-sm font-bold text-navy-900">
                    {selectedRun.expected_waiting_diff_min}m / {selectedRun.estimated_fuel_impact_liters}L
                  </div>
                </div>
              </div>

              {selectedRun.expanded_to_full_fleet && (
                <div className="p-3 rounded bg-amber-50 border border-amber-200 text-xs text-amber-900">
                  <strong>Controlled Fleet Expansion Triggered:</strong> {sanitizeDisplayText(selectedRun.expansion_reason)}
                </div>
              )}

              {selectedRun.infeasibility_explanation && (
                <div className="p-3 rounded bg-red-50 border border-red-200 text-xs text-red-900">
                  <strong>Infeasibility Explanation:</strong> {sanitizeDisplayText(selectedRun.infeasibility_explanation)}
                </div>
              )}

              {(selectedRun.constraint_violations || []).length > 0 && (
                <div className="p-3 rounded bg-red-50 border border-red-300 text-xs text-red-900 space-y-1">
                  <div className="font-bold">Safety / Constraint Violations:</div>
                  <ul className="list-disc pl-4 space-y-0.5">
                    {selectedRun.constraint_violations.map((v: string, idx: number) => (
                      <li key={idx}>{sanitizeDisplayText(v)}</li>
                    ))}
                  </ul>
                </div>
              )}

              {(() => {
                const recs: any[] = selectedRun.recommendations || [];
                const changedRecs = recs.filter((r) => r.is_changed);
                const preservedRecs = recs.filter((r) => !r.is_changed);
                const churnPct = recs.length > 0 ? Math.round((changedRecs.length / recs.length) * 100) : 0;
                return (
                  <div className={`rounded-lg border p-4 space-y-3 ${
                    selectedRun.approval_status === "Pending"
                      ? "bg-amber-50/60 border-amber-300"
                      : "bg-slate-50 border-slate-200"
                  }`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <ShieldCheck className="w-4 h-4 text-teal-700" />
                        <span className="text-xs font-bold text-navy-900">
                          Dispatch Review — Before vs. After (Run #{selectedRun.id})
                        </span>
                        <StatusBadge value={selectedRun.approval_status} />
                        {(selectedRun.constraint_violations || []).some((v: string) =>
                          v.toLowerCase().includes("grade blend deviation")
                        ) && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold border bg-amber-100 text-amber-900 border-amber-300">
                            Grade Blend Deviation
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                        <span>Churn: <strong className="text-navy-900">{changedRecs.length}/{recs.length} ({churnPct}%)</strong></span>
                        <span>Pinned: <strong className="text-emerald-700">{preservedRecs.length}</strong></span>
                        <span>Net Wait Delta: <strong className="text-navy-900">{selectedRun.expected_waiting_diff_min} min</strong></span>
                        <span>Fuel Delta: <strong className="text-navy-900">{selectedRun.estimated_fuel_impact_liters} L</strong></span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <div className="bg-white rounded border border-slate-200 p-3 space-y-1.5">
                        <div className="font-semibold text-amber-800 uppercase tracking-wide text-[11px]">
                          Reassigned Trucks ({changedRecs.length})
                        </div>
                        {changedRecs.length === 0 ? (
                          <div className="text-slate-500">No truck reassignments required — existing fleet schedule preserved.</div>
                        ) : (
                          changedRecs.map((rec) => (
                            <div key={rec.id} className="flex items-center justify-between py-1 border-b border-slate-100 last:border-0">
                              <span className="font-semibold text-navy-900">{rec.truck_code || rec.truck_id}</span>
                              <span className="flex items-center gap-1.5">
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 line-through">
                                  {rec.previous_excavator_code || "Unassigned"}
                                </span>
                                <ArrowRight className="w-3 h-3 text-teal-600" />
                                <span className="px-1.5 py-0.5 rounded bg-teal-100 text-teal-800 font-semibold">
                                  {rec.recommended_excavator_code || rec.recommended_excavator_id}
                                </span>
                              </span>
                            </div>
                          ))
                        )}
                      </div>

                      <div className="bg-white rounded border border-slate-200 p-3 space-y-1.5">
                        <div className="font-semibold text-emerald-800 uppercase tracking-wide text-[11px]">
                          Pinned / Preserved Trucks ({preservedRecs.length})
                        </div>
                        {preservedRecs.length === 0 ? (
                          <div className="text-slate-500">No trucks pinned in this run.</div>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {preservedRecs.map((rec) => (
                              <span key={rec.id} className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 font-medium">
                                {rec.truck_code || rec.truck_id} → {rec.recommended_excavator_code || rec.previous_excavator_code}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {selectedRun.approval_status === "Pending" && hasRole("administrator", "fleet_manager", "dispatcher") && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          onClick={() => handleDecision("approve")}
                          className="flex items-center gap-1 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Approve &amp; Dispatch Changes
                        </button>
                        <button
                          onClick={() => handleDecision("reject")}
                          className="flex items-center gap-1 px-3 py-1.5 rounded bg-red-600 hover:bg-red-700 text-white text-xs font-medium"
                        >
                          <X className="w-3.5 h-3.5" />
                          Reject
                        </button>
                        <button
                          onClick={() => handleTriggerSafr(true)}
                          className="flex items-center gap-1 px-3 py-1.5 rounded bg-slate-700 hover:bg-slate-800 text-white text-xs font-medium"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          Recalculate (Full Fleet)
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()}

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="p-2.5">Truck</th>
                      <th className="p-2.5">Scope</th>
                      <th className="p-2.5">Previous</th>
                      <th className="p-2.5">Recommended</th>
                      <th className="p-2.5">Changed?</th>
                      <th className="p-2.5">Reason / Explanation</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(selectedRun.recommendations || []).map((rec: any) => (
                      <tr key={rec.id} className={rec.is_changed ? "bg-amber-50/40" : ""}>
                        <td className="p-2.5 font-semibold">{rec.truck_code || rec.truck_id}</td>
                        <td className="p-2.5">
                          <StatusBadge value={rec.is_affected ? "Affected" : "Preserved"} />
                        </td>
                        <td className="p-2.5">{rec.previous_excavator_code || "None"}</td>
                        <td className="p-2.5 font-semibold text-teal-700">{rec.recommended_excavator_code || rec.recommended_excavator_id}</td>
                        <td className="p-2.5">{rec.is_changed ? "Yes" : "Preserved"}</td>
                        <td className="p-2.5 text-slate-600">{sanitizeDisplayText(rec.reason)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
