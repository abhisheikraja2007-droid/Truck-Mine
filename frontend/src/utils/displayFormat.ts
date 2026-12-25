const EXACT_LABELS: Record<string, string> = {
  safr_reallocation: "Dispatch Reallocation",
  initial_allocation: "Shift Allocation",
  shift_setup: "Shift Setup",
  demonstration: "Recorded",
  demonstration_dataset: "Recorded Telemetry",
  demonstration_simulator: "Field Playback",
  manual: "Operator Entry",
  manual_entry: "Operator Entry",
  imported: "Imported",
  live: "Live Telemetry",
  Conflict_Delayed: "Hold Delayed",
  Auto_Applied_Initial: "Applied",
  alternative_route_active: "Detour Active",
  blocked_unreachable: "Route Blocked",
  no_destination: "Unassigned",
  on_route: "On Route",
  same_direction: "Same Direction",
  moving_away: "Moving Away",
  excavator_breakdown: "Shovel Fault",
  truck_breakdown: "Truck Fault",
  road_closure: "Road Closure",
  major_congestion: "Heavy Traffic",
  equipment_available: "Equipment Restored",
  ortools_cp_sat: "Constrained Dispatch",
  ortools_min_cost_flow: "Balanced Flow",
  system_default: "System Default",
};

export function formatLabel(raw: string | null | undefined): string {
  if (!raw) return "";
  if (EXACT_LABELS[raw]) return EXACT_LABELS[raw];
  const lower = raw.toLowerCase();
  if (EXACT_LABELS[lower]) return EXACT_LABELS[lower];
  return sanitizeDisplayText(
    raw
      .replace(/edge_(\d+)->edge_(\d+)/gi, "Segment $1 → Segment $2")
      .replace(/edge_start->edge_(\d+)/gi, "Origin → Segment $1")
      .replace(/edge_(\d+)->edge_end/gi, "Segment $1 → Destination")
      .replace(/_/g, " ")
      .replace(/\b[a-z]/g, (c) => c.toUpperCase())
  );
}

export function sanitizeDisplayText(input: string | null | undefined): string {
  if (!input) return "";
  return input
    .replace(/\(Demo\)/gi, "")
    .replace(/Initial Starting Defaults \(Not Site-Validated\)/gi, "Standard Operating Profile")
    .replace(/\bOR-Tools\s+CP-SAT\b/gi, "Dispatch Engine")
    .replace(/\bOR-Tools\s+Min-Cost\s+Flow\b/gi, "Dispatch Engine")
    .replace(/\bMin-Cost\s+Flow\b/gi, "Balanced Dispatch")
    .replace(/\bCP-SAT\b/gi, "Constrained Dispatch")
    .replace(/\bOR-Tools\b/gi, "Dispatch Engine")
    .replace(/\bSA-IMFMS\b/gi, "Haulage Dispatch")
    .replace(/\bSAFR\b/gi, "Dispatch")
    .replace(/A\*\s*/g, "")
    .replace(/\breoptimization\b/gi, "recalculation")
    .replace(/\breoptimize\b/gi, "recalculate")
    .replace(/\bsolver\b/gi, "engine")
    .replace(/\bheuristic\b/gi, "estimate")
    .replace(/\bdemonstration_simulator\b/gi, "field playback")
    .replace(/\bdemonstration_dataset\b/gi, "recorded dataset")
    .replace(/\bdemonstration\b/gi, "recorded")
    .replace(/\bsimulator\b/gi, "playback")
    .replace(/\bwebsocket\b/gi, "live telemetry")
    .replace(/\bendpoint\b/gi, "connection")
    .replace(/\b([a-z]+)_([a-z0-9_]+)\b/gi, (match) =>
      EXACT_LABELS[match] ||
      EXACT_LABELS[match.toLowerCase()] ||
      match
        .split("_")
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ")
    )
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function formatAuditDetails(details: any): string {
  if (!details || typeof details !== "object") return "-";
  const entries = Object.entries(details)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .slice(0, 4)
    .map(([k, v]) => {
      const label = formatLabel(k);
      const val = typeof v === "object" ? JSON.stringify(v) : sanitizeDisplayText(String(v));
      return `${label}: ${val}`;
    });
  return entries.length > 0 ? entries.join(" • ") : "-";
}
