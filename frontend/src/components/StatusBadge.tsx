import React from "react";
import { formatLabel } from "../utils/displayFormat";

const COLOR_MAP: Record<string, string> = {
  Operational: "bg-emerald-100 text-emerald-800 border-emerald-200",
  Available: "bg-emerald-100 text-emerald-800 border-emerald-200",
  Approved: "bg-emerald-100 text-emerald-800 border-emerald-200",
  completed: "bg-emerald-100 text-emerald-800 border-emerald-200",
  Resolved: "bg-emerald-100 text-emerald-800 border-emerald-200",
  Reserved: "bg-teal-100 text-teal-800 border-teal-200",
  Preserved: "bg-emerald-100 text-emerald-800 border-emerald-200",
  Affected: "bg-amber-100 text-amber-800 border-amber-200",
  Assigned: "bg-blue-100 text-blue-800 border-blue-200",
  "Traveling to excavator": "bg-sky-100 text-sky-800 border-sky-200",
  "Traveling to dump site": "bg-sky-100 text-sky-800 border-sky-200",
  Loading: "bg-indigo-100 text-indigo-800 border-indigo-200",
  Dumping: "bg-indigo-100 text-indigo-800 border-indigo-200",
  Busy: "bg-blue-100 text-blue-800 border-blue-200",
  Idle: "bg-amber-100 text-amber-800 border-amber-200",
  Pending: "bg-amber-100 text-amber-800 border-amber-200",
  "Under maintenance": "bg-amber-100 text-amber-800 border-amber-200",
  Medium: "bg-amber-100 text-amber-800 border-amber-200",
  Warning: "bg-amber-100 text-amber-800 border-amber-200",
  Conflict_Delayed: "bg-amber-100 text-amber-800 border-amber-200",
  stale: "bg-amber-100 text-amber-800 border-amber-200",
  approaching: "bg-red-100 text-red-800 border-red-200",
  crossing: "bg-amber-100 text-amber-800 border-amber-200",
  moving_away: "bg-emerald-100 text-emerald-800 border-emerald-200",
  same_direction: "bg-sky-100 text-sky-800 border-sky-200",
  stationary: "bg-slate-200 text-slate-700 border-slate-300",
  Info: "bg-sky-100 text-sky-800 border-sky-200",
  alternative_route_active: "bg-amber-100 text-amber-800 border-amber-200",
  blocked_unreachable: "bg-red-100 text-red-800 border-red-200",
  Breakdown: "bg-red-100 text-red-800 border-red-200",
  Critical: "bg-red-100 text-red-800 border-red-200",
  High: "bg-red-100 text-red-800 border-red-200",
  Active: "bg-red-100 text-red-800 border-red-200",
  Rejected: "bg-red-100 text-red-800 border-red-200",
  infeasible: "bg-red-100 text-red-800 border-red-200",
  Offline: "bg-slate-200 text-slate-700 border-slate-300",
  demonstration: "bg-stone-100 text-stone-700 border-stone-200",
  manual: "bg-slate-100 text-slate-700 border-slate-200",
  imported: "bg-cyan-100 text-cyan-800 border-cyan-200",
  live: "bg-emerald-100 text-emerald-800 border-emerald-200",
};

export const StatusBadge: React.FC<{ value: string }> = ({ value }) => {
  const cls = COLOR_MAP[value] || "bg-slate-100 text-slate-700 border-slate-200";
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border ${cls}`}>
      {formatLabel(value)}
    </span>
  );
};
