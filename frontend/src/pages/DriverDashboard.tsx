import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Compass,
  CornerUpRight,
  MapPin,
  Navigation,
  RefreshCw,
  ShieldAlert,
  Truck,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from "lucide-react";
import { apiRequest } from "../api/client";
import { DriverMap } from "../components/DriverMap";
import { StatusBadge } from "../components/StatusBadge";
import { useWebSocket } from "../context/WebSocketContext";
import { sanitizeDisplayText } from "../utils/displayFormat";

function playAlertTone(isCritical: boolean) {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = isCritical ? 880 : 660;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (isCritical ? 0.35 : 0.2));
  } catch {
    // Ignore audio context restrictions in headless/unsupported environments
  }
}

const SEVERITY_RANK: Record<string, number> = { Critical: 0, Warning: 1, Info: 2 };
const DRIVER_CACHE_KEY = "sa_imfms_driver_cache_v1";

function readCachedDriverData(): { payload: any; cachedAt: string } | null {
  try {
    const raw = window.localStorage.getItem(DRIVER_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.payload && parsed?.cachedAt) return parsed;
  } catch {
    return null;
  }
  return null;
}

export const DriverDashboard: React.FC = () => {
  const { wsStatus, subscribe } = useWebSocket();
  const [data, setData] = useState<any>(() => readCachedDriverData()?.payload ?? null);
  const [cachedAt, setCachedAt] = useState<string | null>(() => readCachedDriverData()?.cachedAt ?? null);
  const [isOfflineFallback, setIsOfflineFallback] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [radiusKm, setRadiusKm] = useState<number>(2);
  const [showAllTrucks, setShowAllTrucks] = useState<boolean>(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(false);
  const [dispatchNotice, setDispatchNotice] = useState<string | null>(null);

  const prevRouteSigRef = useRef<string | null>(null);
  const lastAudibleSigRef = useRef<string>("");

  const loadAssignment = useCallback(
    async (radius = radiusKm, skipAutoNotice = false) => {
      try {
        const res = await apiRequest(`/api/driver/my-assignment?nearby_radius_km=${radius}`);
        const nowIso = new Date().toISOString();
        setData(res);
        setCachedAt(nowIso);
        setIsOfflineFallback(false);
        setError(null);
        try {
          window.localStorage.setItem(DRIVER_CACHE_KEY, JSON.stringify({ payload: res, cachedAt: nowIso }));
        } catch {
          // Ignore storage quota errors
        }

        const destCode = res?.destination?.code || "none";
        const pathSig = (res?.route?.node_path || []).join("-");
        const sig = `${destCode}:${pathSig}`;
        if (!skipAutoNotice && prevRouteSigRef.current !== null && prevRouteSigRef.current !== sig && destCode !== "none") {
          setDispatchNotice(`Destination or route updated: proceed to ${destCode}.`);
        }
        prevRouteSigRef.current = sig;
      } catch (err: any) {
        const cached = readCachedDriverData();
        if (cached?.payload) {
          setData(cached.payload);
          setCachedAt(cached.cachedAt);
          setIsOfflineFallback(true);
          setError(null);
        } else {
          setError(err.message);
        }
      }
    },
    [radiusKm]
  );

  useEffect(() => {
    const handleOffline = () => setIsOfflineFallback(true);
    const handleOnline = () => loadAssignment(radiusKm, true);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, [loadAssignment, radiusKm]);

  useEffect(() => {
    loadAssignment(radiusKm);
    const t = window.setInterval(() => loadAssignment(radiusKm), 15000);
    return () => window.clearInterval(t);
  }, [loadAssignment, radiusKm]);

  useEffect(() => {
    return subscribe((msg) => {
      if (msg.type === "driver_dispatch_updated") {
        setDispatchNotice(
          msg.payload?.reason ||
            `Dispatch updated: proceed to ${msg.payload?.excavator_code || "new destination"}.`
        );
        loadAssignment(radiusKm, true);
      } else if (
        msg.type === "gps_position_updated" ||
        msg.type === "road_status_updated" ||
        msg.type === "road_traffic_alert" ||
        msg.type === "fleet_disruption_notice" ||
        msg.type === "reallocation_auto_applied" ||
        msg.type === "simulator_tick"
      ) {
        loadAssignment(radiusKm);
      }
    });
  }, [subscribe, loadAssignment, radiusKm]);

  const sortedAlerts = useMemo(() => {
    const alerts: any[] = data?.traffic_alerts || [];
    return [...alerts].sort(
      (a, b) => (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3)
    );
  }, [data]);

  useEffect(() => {
    if (!soundEnabled || sortedAlerts.length === 0) return;
    const audible = sortedAlerts.filter((a) => a.audible_alert);
    if (audible.length === 0) return;
    const sig = audible.map((a) => `${a.alert_type}:${a.title}`).join("|");
    if (sig !== lastAudibleSigRef.current) {
      lastAudibleSigRef.current = sig;
      playAlertTone(audible.some((a) => a.severity === "Critical"));
    }
  }, [soundEnabled, sortedAlerts]);

  if (error) {
    return (
      <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
        {error}
      </div>
    );
  }
  if (!data) {
    return <div className="text-sm text-slate-500">Loading in-cab driver awareness...</div>;
  }

  const truck = data.my_truck;
  const nav = data.navigation || {};
  const dest = data.destination;
  const nearbyList: any[] = data.nearby_trucks || [];
  const displayedPeers: any[] = showAllTrucks ? data.other_trucks || [] : nearbyList;
  const lastGpsText = truck.last_gps_at
    ? new Date(truck.last_gps_at).toLocaleTimeString()
    : new Date(truck.last_updated).toLocaleTimeString();

  return (
    <div className="space-y-4 max-w-6xl mx-auto">
      {/* Top In-Cab Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-bold text-navy-900">
              In-Cab Driver Portal — {truck.truck_code}
            </h2>
            <StatusBadge value={truck.status} />
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Real-time location, navigation, nearby vehicles &amp; route awareness
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSoundEnabled((prev) => !prev)}
            className={`flex items-center gap-1.5 px-3 py-2 rounded border text-xs font-semibold ${
              soundEnabled
                ? "bg-teal-600 border-teal-700 text-white"
                : "bg-white border-slate-300 text-slate-700"
            }`}
          >
            {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            {soundEnabled ? "Sound Alerts: On" : "Sound Alerts: Off"}
          </button>
          <button
            type="button"
            onClick={() => loadAssignment(radiusKm)}
            className="flex items-center gap-1.5 px-3 py-2 rounded bg-white border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-navy-900"
          >
            <RefreshCw className="w-4 h-4" />
            Refresh
          </button>
        </div>
      </div>

      {/* Reliability, Stale GPS, Data Origin & Dispatch Update Banners */}
      {isOfflineFallback && (
        <div className="p-3 rounded-lg bg-amber-100 border border-amber-400 flex items-center gap-2.5 text-xs sm:text-sm text-amber-950 font-semibold">
          <WifiOff className="w-5 h-5 text-amber-800 shrink-0" />
          <span>
            Offline — showing last synced route from{" "}
            {cachedAt
              ? `${Math.max(0, Math.round((Date.now() - new Date(cachedAt).getTime()) / 60000))} min ago (${new Date(cachedAt).toLocaleTimeString()})`
              : "local cache"}
            .
          </span>
        </div>
      )}

      {!isOfflineFallback && wsStatus !== "connected" && (
        <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 flex items-center gap-2.5 text-xs sm:text-sm text-amber-950 font-medium">
          <WifiOff className="w-5 h-5 text-amber-700 shrink-0" />
          <span>
            Live telemetry connection is <strong>{wsStatus}</strong>. Showing last received dispatch data while attempting to reconnect.
          </span>
        </div>
      )}

      {truck.is_stale && (
        <div className="p-3 rounded-lg bg-amber-100 border border-amber-400 flex items-center gap-2.5 text-xs sm:text-sm text-amber-950 font-semibold">
          <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0" />
          <span>
            Stale GPS Position Warning: {sanitizeDisplayText(truck.gps_warning) || "GPS updates have stopped arriving. Do not treat old coordinates as live."}
          </span>
        </div>
      )}

      {dispatchNotice && (
        <div className="p-3.5 rounded-lg bg-teal-600 text-white flex items-center justify-between gap-3 shadow-sm">
          <div className="flex items-center gap-2.5 text-sm font-semibold">
            <Navigation className="w-5 h-5 shrink-0" />
            <span>{sanitizeDisplayText(dispatchNotice)}</span>
          </div>
          <button
            type="button"
            onClick={() => setDispatchNotice(null)}
            aria-label="Dismiss dispatch update"
            className="p-1 hover:bg-teal-700 rounded"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Traffic Conflict & Route Warnings */}
      {sortedAlerts.length > 0 && (
        <div className="space-y-2">
          {sortedAlerts.map((alert, idx) => {
            const cls =
              alert.severity === "Critical"
                ? "bg-red-50 border-red-400 text-red-950"
                : alert.severity === "Warning"
                ? "bg-amber-50 border-amber-300 text-amber-950"
                : "bg-sky-50 border-sky-200 text-sky-950";
            return (
              <div
                key={`${alert.alert_type}-${idx}`}
                className={`p-3.5 rounded-lg border-2 flex items-start gap-3 ${cls}`}
              >
                <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold">{sanitizeDisplayText(alert.title)}</span>
                    <StatusBadge value={alert.severity} />
                  </div>
                  <p className="text-xs sm:text-sm mt-0.5">{sanitizeDisplayText(alert.message)}</p>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Primary In-Cab Cards: 1. Where Am I? & 2. Where To Go? */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 1. Current Location */}
        <div className="bg-white p-5 rounded-lg border border-slate-200 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-blue-700">
              <Compass className="w-4 h-4" />
              <span>1. Where Am I Right Now</span>
            </div>
            <span className="text-xs text-slate-500">
              Last GPS: {lastGpsText}
              {truck.position_age_sec != null ? ` (${Math.round(truck.position_age_sec)}s ago)` : ""}
            </span>
          </div>

          <div className="text-2xl font-bold text-navy-900">{truck.current_location}</div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="p-2.5 rounded bg-slate-50 border border-slate-100">
              <div className="text-slate-500">Speed</div>
              <div className="text-base font-bold text-navy-900">{truck.current_speed_kmh} km/h</div>
            </div>
            <div className="p-2.5 rounded bg-slate-50 border border-slate-100">
              <div className="text-slate-500">Direction</div>
              <div className="text-base font-bold text-navy-900">
                {truck.direction_cardinal || "N/A"}
                {truck.heading_deg != null ? ` (${Math.round(truck.heading_deg)}°)` : ""}
              </div>
            </div>
            <div className="p-2.5 rounded bg-slate-50 border border-slate-100">
              <div className="text-slate-500">Road Segment</div>
              <div className="text-sm font-bold text-navy-900 truncate">
                {truck.current_road_condition?.edge_code ||
                  (truck.road_position?.sufficient ? "On Node" : "Off-Network")}
              </div>
            </div>
            <div className="p-2.5 rounded bg-slate-50 border border-slate-100">
              <div className="text-slate-500">Nearest Int.</div>
              <div className="text-sm font-bold text-navy-900 truncate">
                {truck.road_position?.nearest_intersection
                  ? `${truck.road_position.nearest_intersection.node_code} (${truck.road_position.nearest_intersection.distance_km}km)`
                  : "None"}
              </div>
            </div>
          </div>

          {truck.current_road_condition && (
            <div className="text-xs text-slate-600 flex flex-wrap items-center gap-2 pt-1">
              <span>
                Traffic: <strong>{Math.round((truck.current_road_condition.congestion_level || 0) * 100)}%</strong> congestion
              </span>
              <span>•</span>
              <span>
                Condition: <strong>{truck.current_road_condition.road_condition}</strong>
              </span>
              <span>•</span>
              <span>
                Segment Speed: <strong>{truck.current_road_condition.current_speed_kmh} km/h</strong>
              </span>
            </div>
          )}
        </div>

        {/* 2. Where To Go & Next Turn */}
        <div className="bg-white p-5 rounded-lg border-2 border-teal-500/50 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-teal-700">
              <MapPin className="w-4 h-4" />
              <span>
                2. Where To Go ({dest?.type === "dump_site" ? "Dump Site" : "Assigned Excavator"})
              </span>
            </div>
            {nav.route_status && <StatusBadge value={nav.route_status} />}
          </div>

          {dest ? (
            <>
              <div className="text-2xl font-bold text-navy-900">
                {dest.code} — {dest.location_name}
              </div>
              <div className="grid grid-cols-3 gap-2.5 text-xs">
                <div className="p-2.5 rounded bg-teal-50 border border-teal-100">
                  <div className="text-teal-800">Remaining</div>
                  <div className="text-base font-bold text-navy-900">
                    {nav.remaining_distance_km ?? 0} km
                  </div>
                </div>
                <div className="p-2.5 rounded bg-teal-50 border border-teal-100">
                  <div className="text-teal-800">Est. Arrival</div>
                  <div className="text-base font-bold text-navy-900">
                    {nav.estimated_arrival_min ?? 0} min
                  </div>
                </div>
                <div className="p-2.5 rounded bg-teal-50 border border-teal-100">
                  <div className="text-teal-800">Est. Queue</div>
                  <div className="text-base font-bold text-navy-900">
                    {data.assignment?.estimated_waiting_min ?? 0} min
                  </div>
                </div>
              </div>

              {nav.next_turn ? (
                <div className="p-3 rounded-lg bg-navy-900 text-white flex items-center gap-3">
                  <CornerUpRight className="w-6 h-6 text-teal-400 shrink-0" />
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-teal-300 font-semibold">
                      Next Instruction
                    </div>
                    <div className="text-sm sm:text-base font-bold">{sanitizeDisplayText(nav.next_turn.instruction)}</div>
                  </div>
                </div>
              ) : (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs sm:text-sm text-red-900 font-semibold">
                  {nav.route_status === "blocked_unreachable"
                    ? "Route blocked: no passable road to destination."
                    : "Route unavailable — awaiting valid GPS road match."}
                </div>
              )}
            </>
          ) : (
            <div className="py-4 text-base font-semibold text-amber-700">
              Awaiting dispatch assignment
            </div>
          )}
        </div>
      </div>

      {/* Full Mine Road Map */}
      <DriverMap data={data} />

      {/* Turn-by-Turn & Intersection Reservations */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white rounded-lg border border-slate-200 p-4 space-y-2.5">
          <h3 className="text-sm font-bold text-navy-900">Turn-by-Turn Route</h3>
          {(nav.turn_by_turn || []).length === 0 ? (
            <div className="text-xs text-slate-400 py-2">No active route steps.</div>
          ) : (
            <ol className="space-y-2 text-xs">
              {(nav.turn_by_turn || []).map((step: any) => (
                <li
                  key={step.step}
                  className="p-2.5 rounded bg-slate-50 border border-slate-100 flex items-center justify-between gap-2"
                >
                  <div>
                    <span className="font-bold text-teal-700 mr-1.5">{step.step}.</span>
                    <span className="font-medium text-navy-900">{sanitizeDisplayText(step.instruction)}</span>
                  </div>
                  {step.distance_km > 0 && (
                    <span className="text-slate-500 shrink-0">
                      {step.distance_km} km ({Math.round((step.congestion_level || 0) * 100)}% cong.)
                    </span>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>

        <div className="bg-white rounded-lg border border-slate-200 p-4 space-y-2.5">
          <h3 className="text-sm font-bold text-navy-900">Intersection Passage Schedule</h3>
          {(data.intersection_reservations || []).length === 0 ? (
            <div className="text-xs text-slate-400 py-2">No active intersection reservations on route.</div>
          ) : (
            <div className="space-y-2 text-xs">
              {(data.intersection_reservations || []).map((res: any) => (
                <div
                  key={res.id}
                  className="p-2.5 rounded bg-slate-50 border border-slate-100 flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="font-semibold text-navy-900">
                      {res.node_code || `Node #${res.node_id}`} — {res.node_name || "Intersection"}
                    </div>
                    <div className="text-slate-500">
                      ETA: {new Date(res.estimated_arrival).toLocaleTimeString()}
                      {res.waiting_delay_sec > 0 ? ` • Hold delay: ${res.waiting_delay_sec}s` : ""}
                    </div>
                  </div>
                  <StatusBadge value={res.status} />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Nearby & Site Trucks */}
      <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
        <div className="p-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Truck className="w-4 h-4 text-navy-900" />
            <span className="text-sm font-bold text-navy-900">
              Nearby Trucks ({nearbyList.length} within {radiusKm} km)
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="flex items-center gap-1.5 text-slate-600">
              <span>Radius:</span>
              <select
                value={radiusKm}
                onChange={(e) => setRadiusKm(Number(e.target.value))}
                className="border border-slate-300 rounded px-2 py-1 bg-white"
              >
                <option value={1}>1 km</option>
                <option value={2}>2 km</option>
                <option value={5}>5 km</option>
              </select>
            </label>
            <button
              type="button"
              onClick={() => setShowAllTrucks((v) => !v)}
              className="px-2.5 py-1 rounded border border-slate-300 hover:bg-slate-50 font-medium text-navy-900"
            >
              {showAllTrucks
                ? `Show Nearby Only (${nearbyList.length})`
                : `Show All Site Trucks (${(data.other_trucks || []).length})`}
            </button>
          </div>
        </div>

        {displayedPeers.length === 0 ? (
          <div className="p-4 text-xs text-slate-400 text-center">
            No trucks detected within {radiusKm} km.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="p-3">Truck</th>
                  <th className="p-3">Distance</th>
                  <th className="p-3">Movement</th>
                  <th className="p-3">Speed / Dir</th>
                  <th className="p-3">Location</th>
                  <th className="p-3">Destination</th>
                  <th className="p-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {displayedPeers.map((t: any) => (
                  <tr key={t.id}>
                    <td className="p-3 font-bold text-navy-900">
                      {t.truck_code}
                      {t.is_stale && (
                        <span className="ml-1.5 text-[10px] text-amber-700 font-semibold">(Stale)</span>
                      )}
                    </td>
                    <td className="p-3 font-semibold">
                      {t.distance_km < 1 ? `${Math.round(t.distance_m)} m` : `${t.distance_km} km`}
                    </td>
                    <td className="p-3">
                      <StatusBadge value={t.movement_status || "stationary"} />
                    </td>
                    <td className="p-3">
                      {t.current_speed_kmh} km/h {t.direction_cardinal || ""}
                    </td>
                    <td className="p-3">{t.current_location}</td>
                    <td className="p-3 text-teal-700 font-medium">
                      {t.assigned_excavator_code
                        ? `${t.assigned_excavator_code} (${t.assigned_excavator_location})`
                        : "Unassigned"}
                    </td>
                    <td className="p-3">
                      <StatusBadge value={t.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Safety Disclaimer */}
      {data.safety_disclaimer && (
        <div className="p-3 rounded-lg bg-slate-100 border border-slate-200 text-[11px] text-slate-600">
          <strong>Safety Notice:</strong> {sanitizeDisplayText(data.safety_disclaimer)}
        </div>
      )}
    </div>
  );
};
