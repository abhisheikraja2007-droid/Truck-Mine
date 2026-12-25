import React, { useCallback, useEffect, useRef, useState } from "react";
import L from "leaflet";
import {
  AlertTriangle,
  Database,
  Layers,
  Palette,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Zap,
} from "lucide-react";
import { apiRequest } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { useAuth } from "../context/AuthContext";
import { useWebSocket } from "../context/WebSocketContext";
import { sanitizeDisplayText } from "../utils/displayFormat";
import {
  BASE_MAP_LAYERS,
  BaseMapId,
  buildCurvedEdgePoints,
  buildCurvedRoutePoints,
  DEFAULT_MAP_STYLE,
  loadMapStyle,
  MAP_STYLE_PRESETS,
  MapStyleConfig,
  projectPointOntoRoute,
  saveMapStyle,
} from "../utils/mapTheme";

const SHOW_DEV_TOOLS = import.meta.env.VITE_DEV_TOOLS === "true";

export const LiveFleetMap: React.FC = () => {
  const { hasRole } = useAuth();
  const { subscribe } = useWebSocket();
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const staticLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const truckMarkersRef = useRef<Record<number, { marker: L.CircleMarker; lat: number; lon: number; targetLat: number; targetLon: number }>>({});
  const animFrameRef = useRef<number | null>(null);
  const hasFitBoundsRef = useRef(false);

  const [mapStyle, setMapStyle] = useState<MapStyleConfig>(() => loadMapStyle());
  const [showStylePanel, setShowStylePanel] = useState(false);

  const updateMapStyle = (patch: Partial<MapStyleConfig>) => {
    setMapStyle((prev) => {
      const next = { ...prev, ...patch };
      saveMapStyle(next);
      return next;
    });
  };

  const [trucks, setTrucks] = useState<any[]>([]);
  const [excavators, setExcavators] = useState<any[]>([]);
  const [dumpSites, setDumpSites] = useState<any[]>([]);
  const [nodes, setNodes] = useState<any[]>([]);
  const [edges, setEdges] = useState<any[]>([]);
  const [simStatus, setSimStatus] = useState<any>(null);
  const [speedMult, setSpeedMult] = useState<number>(2);
  const [selectedTruckId, setSelectedTruckId] = useState<number | null>(null);
  const [lastSync, setLastSync] = useState<string>("");
  const [activityFeed, setActivityFeed] = useState<string[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const pushActivity = useCallback((text: string) => {
    const stamp = new Date().toLocaleTimeString();
    setActivityFeed((prev) => [`[${stamp}] ${text}`, ...prev].slice(0, 12));
  }, []);

  const loadMapData = useCallback(async () => {
    const [t, e, d, n, ed, sim] = await Promise.all([
      apiRequest("/api/trucks"),
      apiRequest("/api/excavators"),
      apiRequest("/api/dump-sites"),
      apiRequest("/api/road-network/nodes"),
      apiRequest("/api/road-network/edges"),
      apiRequest("/api/simulator/status"),
    ]);
    setTrucks(t);
    setExcavators(e);
    setDumpSites(d);
    setNodes(n);
    setEdges(ed);
    setSimStatus(sim);
    setLastSync(new Date().toLocaleTimeString());
  }, []);

  useEffect(() => {
    loadMapData();
    const timer = setInterval(loadMapData, 10000);
    const unsub = subscribe((msg) => {
      if (msg.type === "reallocation_auto_applied") {
        pushActivity(
          `Auto-Dispatch Applied (Run #${msg.payload.run_id}): ${msg.payload.assignments_changed_count} changed, ${msg.payload.preserved_count} preserved`
        );
        loadMapData();
      } else if (msg.type === "operational_event") {
        pushActivity(`Incident [${msg.payload.severity}]: ${sanitizeDisplayText(msg.payload.title)}`);
        loadMapData();
      } else if (msg.type === "road_status_updated") {
        pushActivity(
          `Road ${msg.payload.edge_code}: ${msg.payload.is_available ? "Reopened" : "CLOSED"} (Cong: ${Math.round(
            (msg.payload.congestion_level || 0) * 100
          )}%)`
        );
        loadMapData();
      } else if (msg.type === "gps_position_updated" || msg.type === "reallocation_approved" || msg.type === "simulator_tick") {
        loadMapData();
      }
    });
    return () => {
      clearInterval(timer);
      unsub();
    };
  }, [subscribe, loadMapData, pushActivity]);

  useEffect(() => {
    if (!mapContainerRef.current) return;
    if (!mapInstanceRef.current) {
      mapInstanceRef.current = L.map(mapContainerRef.current, { attributionControl: false }).setView([-23.51, 118.618], 14);
      staticLayerGroupRef.current = L.layerGroup().addTo(mapInstanceRef.current);
    }

    const map = mapInstanceRef.current;
    const staticGroup = staticLayerGroupRef.current!;
    const layerDef = BASE_MAP_LAYERS[mapStyle.baseMap];
    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
      tileLayerRef.current = null;
    }
    if (layerDef?.url) {
      tileLayerRef.current = L.tileLayer(layerDef.url, { maxZoom: layerDef.maxZoom }).addTo(map);
    }

    staticGroup.clearLayers();

    const nodeMap: Record<number, any> = {};
    nodes.forEach((n) => {
      nodeMap[n.id] = n;
    });

    const edgeLookup: Record<string, number> = {};

    // Optional Pit Bench Contours derived dynamically from pit nodes
    if (mapStyle.showBenchContours && nodes.length >= 3) {
      const avgLat = nodes.reduce((acc, n) => acc + n.latitude, 0) / nodes.length;
      const avgLon = nodes.reduce((acc, n) => acc + n.longitude, 0) / nodes.length;
      [600, 1100, 1650].forEach((radiusM, idx) => {
        L.circle([avgLat, avgLon], {
          radius: radiusM,
          color: mapStyle.baseMap === "satellite" ? "rgba(250, 246, 238, 0.28)" : "rgba(140, 71, 22, 0.22)",
          weight: 1.5,
          dashArray: "6,8",
          fillColor: mapStyle.baseMap === "satellite" ? "#261C15" : "#E8DFCF",
          fillOpacity: idx === 0 ? 0.08 : 0.03,
          interactive: false,
        }).addTo(staticGroup);
      });
    }

    // Cased curved haul roads (outer shoulder + customizable inner lane)
    edges.forEach((edge) => {
      const fn = nodeMap[edge.from_node_id];
      const tn = nodeMap[edge.to_node_id];
      if (!fn || !tn) return;
      const canonicalKey =
        edge.from_node_id < edge.to_node_id
          ? `${edge.from_node_id}-${edge.to_node_id}`
          : `${edge.to_node_id}-${edge.from_node_id}`;
      edgeLookup[canonicalKey] = edge.id;
      const curvePts =
        edge.from_node_id < edge.to_node_id
          ? buildCurvedEdgePoints(fn.latitude, fn.longitude, tn.latitude, tn.longitude, edge.id)
          : buildCurvedEdgePoints(tn.latitude, tn.longitude, fn.latitude, fn.longitude, edge.id).reverse();

      const closed = !edge.is_available || edge.is_restricted;
      const laneColor = closed
        ? mapStyle.closedRoadColor
        : edge.congestion_level >= 0.7
        ? mapStyle.congestedRoadColor
        : mapStyle.openRoadColor;

      L.polyline(curvePts, {
        color: "#261C15",
        weight: mapStyle.roadWidth + 4,
        opacity: 0.45,
        lineCap: "round",
        lineJoin: "round",
      }).addTo(staticGroup);

      L.polyline(curvePts, {
        color: laneColor,
        weight: mapStyle.roadWidth,
        opacity: 0.92,
        lineCap: "round",
        lineJoin: "round",
        dashArray: closed ? "8,6" : undefined,
      })
        .bindPopup(
          `<strong>${edge.edge_code}: ${edge.name}</strong><br/>Distance: ${edge.distance_km} km<br/>Congestion: ${Math.round(
            edge.congestion_level * 100
          )}%<br/>Speed: ${edge.current_speed_kmh}/${edge.max_speed_kmh} km/h<br/>Available: ${edge.is_available ? "Yes" : "CLOSED"}`
        )
        .addTo(staticGroup);
    });

    nodes.forEach((n) => {
      if (n.is_intersection) {
        L.circleMarker([n.latitude, n.longitude], {
          radius: 5,
          color: "#261C15",
          weight: 1.5,
          fillColor: mapStyle.congestedRoadColor,
          fillOpacity: 0.95,
        })
          .bindPopup(`<strong>Intersection: ${n.name}</strong><br/>Code: ${n.node_code}`)
          .addTo(staticGroup);
      }
    });

    // Highlight selected truck's curved active route with animated directional flow
    const selectedTruck = trucks.find((t) => t.id === selectedTruckId) || trucks[0];
    if (selectedTruck?.current_route_json) {
      try {
        const r = JSON.parse(selectedTruck.current_route_json);
        const coords = buildCurvedRoutePoints(r.node_path || [], nodeMap, edgeLookup);
        if (coords.length >= 2) {
          L.polyline(coords, {
            color: "#FAF6EE",
            weight: mapStyle.roadWidth + 5,
            opacity: 0.55,
            lineCap: "round",
            lineJoin: "round",
          }).addTo(staticGroup);
          L.polyline(coords, {
            color: mapStyle.activeRouteColor,
            weight: mapStyle.roadWidth + 2,
            opacity: 0.95,
            lineCap: "round",
            lineJoin: "round",
          }).addTo(staticGroup);
          L.polyline(coords, {
            color: "#FAF6EE",
            weight: Math.max(2, Math.round(mapStyle.roadWidth * 0.55)),
            opacity: 0.9,
            dashArray: "10, 14",
            lineCap: "round",
            className: "route-flow-line",
          })
            .bindPopup(`<strong>${selectedTruck.truck_code} Active Haul Route</strong>`)
            .addTo(staticGroup);
        }
      } catch {
        // ignore invalid route json
      }
    }

    excavators.forEach((exc) => {
      const color = exc.is_available ? "#16a34a" : "#dc2626";
      L.circleMarker([exc.latitude, exc.longitude], {
        radius: 10,
        color: "#0f1e36",
        weight: 2,
        fillColor: color,
        fillOpacity: 0.95,
      })
        .bindPopup(
          `<strong>Excavator ${exc.excavator_code}</strong><br/>${sanitizeDisplayText(exc.name)}<br/>Status: ${exc.status}<br/>Queue: ${exc.assigned_truck_count}/${exc.max_queue_capacity}`
        )
        .addTo(staticGroup);
    });

    dumpSites.forEach((ds) => {
      L.circleMarker([ds.latitude, ds.longitude], {
        radius: 8,
        color: "#0f1e36",
        weight: 2,
        fillColor: "#8b5cf6",
        fillOpacity: 0.9,
      })
        .bindPopup(`<strong>Dump Site ${ds.site_code}</strong><br/>${sanitizeDisplayText(ds.name)}<br/>Material: ${ds.material_type}`)
        .addTo(staticGroup);
    });

    // Smooth animated truck markers projected onto curved routes
    const activeIds = new Set<number>();
    const seenCoords: Record<string, number> = {};
    trucks.forEach((tr) => {
      activeIds.add(tr.id);
      let targetLat = tr.latitude;
      let targetLon = tr.longitude;

      if (tr.current_route_json) {
        try {
          const r = JSON.parse(tr.current_route_json);
          const routePts = buildCurvedRoutePoints(r.node_path || [], nodeMap, edgeLookup);
          [targetLat, targetLon] = projectPointOntoRoute(tr.latitude, tr.longitude, routePts);
        } catch {
          // ignore
        }
      }

      const key = `${targetLat.toFixed(4)},${targetLon.toFixed(4)}`;
      const idx = seenCoords[key] || 0;
      seenCoords[key] = idx + 1;
      if (idx > 0) {
        const angle = idx * 0.95;
        targetLat += Math.sin(angle) * 0.00024;
        targetLon += Math.cos(angle) * 0.00024;
      }

      const isSelected = tr.id === (selectedTruck?.id ?? null);
      const fillColor = tr.status === "Breakdown" ? "#dc2626" : tr.assigned_excavator_id ? "#2563eb" : "#64748b";
      const popupHtml = `<strong>Truck ${tr.truck_code}</strong><br/>Status: ${tr.status}<br/>Capacity: ${tr.payload_capacity_tonnes}t<br/>Speed: ${
        tr.current_speed_kmh ?? 0
      } km/h • Heading: ${tr.heading_deg != null ? `${Math.round(tr.heading_deg)}°` : "N/A"}<br/>GPS: ${
        tr.is_stale ? `Stale (${sanitizeDisplayText(tr.gps_warning) || "outdated"})` : "Active"
      }<br/>Updated: ${new Date(tr.last_gps_at || tr.last_updated).toLocaleString()}`;

      const existing = truckMarkersRef.current[tr.id];
      if (existing) {
        existing.targetLat = targetLat;
        existing.targetLon = targetLon;
        existing.marker.setStyle({
          radius: isSelected ? 9 : 7,
          color: isSelected ? "#0f1e36" : tr.is_stale ? "#f59e0b" : "#ffffff",
          weight: isSelected ? 3 : 2.5,
          fillColor,
          fillOpacity: 0.95,
        });
        existing.marker.setPopupContent(popupHtml);
      } else {
        const marker = L.circleMarker([targetLat, targetLon], {
          radius: isSelected ? 9 : 7,
          color: isSelected ? "#0f1e36" : tr.is_stale ? "#f59e0b" : "#ffffff",
          weight: isSelected ? 3 : 2.5,
          fillColor,
          fillOpacity: 0.95,
        })
          .on("click", () => setSelectedTruckId(tr.id))
          .bindPopup(popupHtml)
          .addTo(map);
        truckMarkersRef.current[tr.id] = { marker, lat: targetLat, lon: targetLon, targetLat, targetLon };
      }
    });

    Object.keys(truckMarkersRef.current).forEach((idStr) => {
      const idNum = Number(idStr);
      if (!activeIds.has(idNum)) {
        truckMarkersRef.current[idNum].marker.remove();
        delete truckMarkersRef.current[idNum];
      }
    });

    if (animFrameRef.current === null) {
      const stepAnimation = () => {
        Object.values(truckMarkersRef.current).forEach((entry) => {
          const dLat = entry.targetLat - entry.lat;
          const dLon = entry.targetLon - entry.lon;
          if (Math.abs(dLat) > 1e-6 || Math.abs(dLon) > 1e-6) {
            entry.lat += dLat * 0.14;
            entry.lon += dLon * 0.14;
            entry.marker.setLatLng([entry.lat, entry.lon]);
          }
        });
        animFrameRef.current = window.requestAnimationFrame(stepAnimation);
      };
      animFrameRef.current = window.requestAnimationFrame(stepAnimation);
    }

    if (!hasFitBoundsRef.current) {
      const pts: [number, number][] = [
        ...nodes.map((n) => [n.latitude, n.longitude] as [number, number]),
        ...trucks.map((t) => [t.latitude, t.longitude] as [number, number]),
        ...excavators.map((e) => [e.latitude, e.longitude] as [number, number]),
      ];
      if (pts.length > 0) {
        map.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 15 });
        hasFitBoundsRef.current = true;
      }
    }
  }, [trucks, excavators, dumpSites, nodes, edges, selectedTruckId, mapStyle]);

  useEffect(() => {
    return () => {
      if (animFrameRef.current !== null) {
        window.cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
    };
  }, []);

  const handleLoadComplexMine = async () => {
    setBusyAction("complex");
    try {
      hasFitBoundsRef.current = false;
      const res = await apiRequest("/api/simulator/load-complex-mine", { method: "POST" });
      pushActivity(`Loaded complex mine (${res.trucks} trucks, ${res.excavators} excavators, ${res.edges} roads)`);
      await loadMapData();
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleSim = async () => {
    setBusyAction("sim");
    try {
      if (simStatus?.running) {
        await apiRequest("/api/simulator/stop", { method: "POST" });
        pushActivity("Field playback paused");
      } else {
        await apiRequest("/api/simulator/start", {
          method: "POST",
          body: JSON.stringify({ speed_multiplier: speedMult }),
        });
        pushActivity(`Field playback started (${speedMult}x)`);
      }
      await loadMapData();
    } finally {
      setBusyAction(null);
    }
  };

  const handleStepSim = async () => {
    setBusyAction("step");
    try {
      await apiRequest("/api/simulator/step", { method: "POST" });
      await loadMapData();
    } finally {
      setBusyAction(null);
    }
  };

  const handleTruckBreakdownToggle = async (truck: any) => {
    const isDown = truck.status === "Breakdown" || truck.status === "Under maintenance";
    await apiRequest("/api/events", {
      method: "POST",
      body: JSON.stringify({
        event_type: isDown ? "equipment_available" : "truck_breakdown",
        title: isDown ? `${truck.truck_code} repaired & available` : `Real-time breakdown on ${truck.truck_code}`,
        truck_ids: [truck.id],
        trigger_optimization: true,
      }),
    });
    await loadMapData();
  };

  const handleExcavatorBreakdownToggle = async (exc: any) => {
    const isDown = !exc.is_available || exc.status === "Breakdown";
    await apiRequest("/api/events", {
      method: "POST",
      body: JSON.stringify({
        event_type: isDown ? "equipment_available" : "excavator_breakdown",
        title: isDown ? `${exc.excavator_code} restored` : `Breakdown on ${exc.excavator_code}`,
        excavator_ids: [exc.id],
        trigger_optimization: true,
      }),
    });
    await loadMapData();
  };

  const handleToggleRoad = async (edge: any) => {
    await apiRequest(`/api/road-network/edges/${edge.id}`, {
      method: "PUT",
      body: JSON.stringify({ is_available: !edge.is_available, is_restricted: edge.is_available }),
    });
    await loadMapData();
  };

  const excById: Record<number, any> = {};
  excavators.forEach((e) => {
    excById[e.id] = e;
  });

  const canControl = hasRole("administrator", "fleet_manager", "dispatcher");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold text-navy-900">Live Fleet Map</h2>
          <p className="text-xs text-slate-500">
            Last sync: {lastSync || "Loading..."} • Select any truck to view its active route.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="flex items-center gap-1.5 bg-white border border-cream-300 rounded-xl px-2.5 py-1">
            <Layers className="w-3.5 h-3.5 text-terracotta-600" />
            <select
              aria-label="Map layer"
              value={mapStyle.baseMap}
              onChange={(e) => updateMapStyle({ baseMap: e.target.value as BaseMapId })}
              className="bg-transparent text-xs font-medium text-navy-900 focus:outline-none"
            >
              {Object.entries(BASE_MAP_LAYERS).map(([id, def]) => (
                <option key={id} value={id}>{def.label}</option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={() => setShowStylePanel((v) => !v)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors ${
              showStylePanel
                ? "bg-terracotta-600 text-white border-terracotta-600"
                : "bg-white text-navy-900 border-cream-300 hover:bg-cream-100"
            }`}
          >
            <Palette className="w-3.5 h-3.5" />
            Road Colors
          </button>
          <StatusBadge value="Operational" />
          <StatusBadge value="Assigned" />
          <StatusBadge value="Breakdown" />
        </div>
      </div>

      {showStylePanel && (
        <div className="bg-white p-3.5 rounded-2xl border border-cream-300 shadow-sm space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-navy-900">Map &amp; Haul Road Appearance</div>
            <div className="flex flex-wrap items-center gap-1.5">
              {Object.entries(MAP_STYLE_PRESETS).map(([key, preset]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => updateMapStyle(preset.style)}
                  className="px-2.5 py-1 rounded-lg bg-cream-100 hover:bg-cream-200 border border-cream-300 text-navy-800 font-medium"
                >
                  {preset.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => updateMapStyle(DEFAULT_MAP_STYLE)}
                className="px-2.5 py-1 rounded-lg bg-white hover:bg-cream-100 border border-cream-300 text-navy-700"
              >
                Reset
              </button>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 items-center">
            <label className="flex items-center gap-2">
              <input
                type="color"
                value={mapStyle.openRoadColor}
                onChange={(e) => updateMapStyle({ openRoadColor: e.target.value })}
                className="w-7 h-7 rounded cursor-pointer border border-cream-300"
              />
              <span className="text-navy-800">Open Road</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="color"
                value={mapStyle.congestedRoadColor}
                onChange={(e) => updateMapStyle({ congestedRoadColor: e.target.value })}
                className="w-7 h-7 rounded cursor-pointer border border-cream-300"
              />
              <span className="text-navy-800">Congested</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="color"
                value={mapStyle.closedRoadColor}
                onChange={(e) => updateMapStyle({ closedRoadColor: e.target.value })}
                className="w-7 h-7 rounded cursor-pointer border border-cream-300"
              />
              <span className="text-navy-800">Closed Road</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="color"
                value={mapStyle.activeRouteColor}
                onChange={(e) => updateMapStyle({ activeRouteColor: e.target.value })}
                className="w-7 h-7 rounded cursor-pointer border border-cream-300"
              />
              <span className="text-navy-800">Active Route</span>
            </label>
            <label className="flex items-center gap-2">
              <span className="text-navy-800">Width</span>
              <input
                type="range"
                min={2}
                max={8}
                value={mapStyle.roadWidth}
                onChange={(e) => updateMapStyle({ roadWidth: Number(e.target.value) })}
                className="w-20 accent-terracotta-600"
              />
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={mapStyle.showBenchContours}
                onChange={(e) => updateMapStyle({ showBenchContours: e.target.checked })}
              />
              <span className="text-navy-800">Pit Contours</span>
            </label>
          </div>
        </div>
      )}

      {canControl && (
        <div className="bg-white p-3 rounded-2xl border border-cream-300 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleToggleSim}
              disabled={busyAction !== null}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-white font-semibold shadow-sm ${
                simStatus?.running ? "bg-amber-600 hover:bg-amber-700" : "bg-terracotta-600 hover:bg-terracotta-700"
              }`}
            >
              {simStatus?.running ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {simStatus?.running ? "Pause Live Flow" : "Play Live Flow"}
            </button>
            <button
              onClick={handleStepSim}
              disabled={busyAction !== null || simStatus?.running}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-cream-300 hover:bg-cream-100 font-medium text-navy-900 disabled:opacity-50"
            >
              <SkipForward className="w-3.5 h-3.5" />
              Advance Step
            </button>
            <select
              value={speedMult}
              onChange={(e) => setSpeedMult(Number(e.target.value))}
              className="border border-cream-300 rounded-xl px-2.5 py-1.5 bg-cream-50 font-medium text-navy-900"
            >
              <option value={1}>1x Speed</option>
              <option value={2}>2x Speed</option>
              <option value={5}>5x Speed</option>
            </select>
            {SHOW_DEV_TOOLS && hasRole("administrator", "fleet_manager") && (
              <button
                onClick={handleLoadComplexMine}
                disabled={busyAction !== null}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-navy-800 hover:bg-navy-900 text-white font-semibold disabled:opacity-60"
              >
                <Database className="w-3.5 h-3.5" />
                {busyAction === "complex" ? "Loading..." : "Reset Mine Network"}
              </button>
            )}
          </div>
          <div className="text-navy-600 font-medium">
            Fleet Motion: <strong className="text-navy-900">{simStatus?.running ? "Active" : "Paused"}</strong>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 bg-white rounded-lg border border-slate-200 overflow-hidden">
          <div
            ref={mapContainerRef}
            className="w-full h-[500px]"
            style={{
              backgroundColor: mapStyle.baseMap === "pit_grid" ? "#EDE5D7" : "#261C15",
              backgroundImage:
                mapStyle.baseMap === "pit_grid"
                  ? "linear-gradient(to right, rgba(140,71,22,0.08) 1px, transparent 1px), linear-gradient(to bottom, rgba(140,71,22,0.08) 1px, transparent 1px)"
                  : undefined,
              backgroundSize: mapStyle.baseMap === "pit_grid" ? "36px 36px" : undefined,
            }}
          />
        </div>

        {/* Live Activity + Excavator/Road Quick Triggers */}
        <div className="space-y-4">
          <div className="bg-white rounded-lg border border-slate-200 p-3 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-navy-900">
              <Zap className="w-4 h-4 text-teal-600" />
              <span>Live Dispatch &amp; Operational Feed</span>
            </div>
            <div className="space-y-1 max-h-40 overflow-y-auto text-[11px] font-mono text-slate-700">
              {activityFeed.length === 0 ? (
                <div className="text-slate-400 font-sans">Live dispatch decisions and road status updates appear here.</div>
              ) : (
                activityFeed.map((item, i) => (
                  <div key={i} className="p-1.5 rounded bg-slate-50 border border-slate-100">
                    {item}
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="bg-white rounded-lg border border-slate-200 p-3 space-y-2">
            <div className="text-xs font-bold text-navy-900">Excavator Status</div>
            <div className="space-y-1.5 text-xs">
              {excavators.map((exc) => {
                const isDown = !exc.is_available || exc.status === "Breakdown";
                return (
                  <div key={exc.id} className="flex items-center justify-between p-2 rounded bg-slate-50 border border-slate-100">
                    <div>
                      <span className="font-bold text-navy-900">{exc.excavator_code}</span>{" "}
                      <span className="text-slate-500">({exc.assigned_truck_count}/{exc.max_queue_capacity})</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge value={exc.status} />
                      {canControl && (
                        <button
                          onClick={() => handleExcavatorBreakdownToggle(exc)}
                          className={`px-2 py-1 rounded text-[11px] font-semibold text-white ${
                            isDown ? "bg-emerald-600 hover:bg-emerald-700" : "bg-red-600 hover:bg-red-700"
                          }`}
                        >
                          {isDown ? "Restore" : "Report Fault"}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="bg-white rounded-lg border border-slate-200 p-3 space-y-2">
            <div className="text-xs font-bold text-navy-900">Haul Road Controls</div>
            <div className="space-y-1 max-h-40 overflow-y-auto text-xs">
              {edges.map((ed) => (
                <div key={ed.id} className="flex items-center justify-between p-1.5 rounded bg-slate-50 border border-slate-100">
                  <span className="truncate pr-2">
                    <strong>{ed.edge_code}</strong> ({Math.round(ed.congestion_level * 100)}%)
                  </span>
                  {canControl && (
                    <button
                      onClick={() => handleToggleRoad(ed)}
                      className={`px-2 py-0.5 rounded text-[11px] font-medium border ${
                        ed.is_available
                          ? "border-red-300 text-red-700 hover:bg-red-50"
                          : "border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                      }`}
                    >
                      {ed.is_available ? "Close" : "Open"}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Live Fleet Allocations Table */}
      <div className="bg-white rounded-lg border border-slate-200 overflow-x-auto">
        <div className="p-3 border-b border-slate-200 text-xs font-bold text-navy-900">
          Active Fleet Assignments ({trucks.length} Trucks)
        </div>
        <table className="w-full text-xs text-left">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="p-2.5">Truck</th>
              <th className="p-2.5">Status</th>
              <th className="p-2.5">Assigned Excavator</th>
              <th className="p-2.5">Speed / Heading</th>
              <th className="p-2.5">Current Road / Location</th>
              <th className="p-2.5">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {trucks.map((tr) => {
              const isDown = tr.status === "Breakdown" || tr.status === "Under maintenance";
              const exc = tr.assigned_excavator_id ? excById[tr.assigned_excavator_id] : null;
              return (
                <tr
                  key={tr.id}
                  onClick={() => setSelectedTruckId(tr.id)}
                  className={`cursor-pointer hover:bg-slate-50 ${
                    selectedTruckId === tr.id ? "bg-teal-50/60" : ""
                  }`}
                >
                  <td className="p-2.5 font-bold text-navy-900">{tr.truck_code}</td>
                  <td className="p-2.5"><StatusBadge value={tr.status} /></td>
                  <td className="p-2.5 font-semibold text-teal-700">
                    {exc ? `${exc.excavator_code} (${exc.location_name})` : "Unassigned"}
                  </td>
                  <td className="p-2.5">
                    {tr.current_speed_kmh} km/h • {tr.heading_deg != null ? `${Math.round(tr.heading_deg)}°` : "N/A"}
                  </td>
                  <td className="p-2.5">{tr.current_location}</td>
                  <td className="p-2.5" onClick={(e) => e.stopPropagation()}>
                    {canControl && (
                      <button
                        onClick={() => handleTruckBreakdownToggle(tr)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold text-white ${
                          isDown ? "bg-emerald-600 hover:bg-emerald-700" : "bg-red-600 hover:bg-red-700"
                        }`}
                      >
                        {isDown ? <RotateCcw className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
                        {isDown ? "Return to Service" : "Report Fault"}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
