import React, { useEffect, useRef } from "react";
import L from "leaflet";
import { Crosshair, Maximize2 } from "lucide-react";
import { formatLabel, sanitizeDisplayText } from "../utils/displayFormat";
import { BASE_MAP_LAYERS, buildCurvedEdgePoints, buildCurvedRoutePoints, loadMapStyle, MapStyleConfig } from "../utils/mapTheme";

interface DriverMapProps {
  data: any;
}

export const DriverMap: React.FC<DriverMapProps> = ({ data }) => {
  const mapRef = useRef<HTMLDivElement | null>(null);
  const leafletRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const hasFitBoundsRef = useRef(false);
  const [mapStyle, setMapStyle] = React.useState<MapStyleConfig>(() => loadMapStyle());

  useEffect(() => {
    const onStyleChange = () => setMapStyle(loadMapStyle());
    window.addEventListener("haulage-map-style-changed", onStyleChange);
    return () => window.removeEventListener("haulage-map-style-changed", onStyleChange);
  }, []);

  const collectAllPoints = (): [number, number][] => {
    const pts: [number, number][] = [];
    if (data?.my_truck) {
      pts.push([data.my_truck.latitude, data.my_truck.longitude]);
    }
    (data?.map_context?.nodes || []).forEach((n: any) => pts.push([n.latitude, n.longitude]));
    (data?.map_context?.excavators || []).forEach((e: any) => pts.push([e.latitude, e.longitude]));
    (data?.map_context?.dump_sites || []).forEach((d: any) => pts.push([d.latitude, d.longitude]));
    (data?.other_trucks || []).forEach((t: any) => pts.push([t.latitude, t.longitude]));
    return pts;
  };

  const centerOnMyTruck = () => {
    if (!leafletRef.current || !data?.my_truck) return;
    leafletRef.current.setView([data.my_truck.latitude, data.my_truck.longitude], 15);
  };

  const fitFullMine = () => {
    if (!leafletRef.current) return;
    const pts = collectAllPoints();
    if (pts.length > 0) {
      leafletRef.current.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 15 });
    }
  };

  useEffect(() => {
    if (!data || !mapRef.current) return;
    if (!leafletRef.current) {
      leafletRef.current = L.map(mapRef.current, { attributionControl: false }).setView(
        [data.my_truck.latitude, data.my_truck.longitude],
        14
      );
    }

    const map = leafletRef.current;
    const layerDef = BASE_MAP_LAYERS[mapStyle.baseMap];
    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
      tileLayerRef.current = null;
    }
    if (layerDef?.url) {
      tileLayerRef.current = L.tileLayer(layerDef.url, { maxZoom: layerDef.maxZoom }).addTo(map);
    }

    map.eachLayer((layer) => {
      if (!(layer instanceof L.TileLayer)) {
        map.removeLayer(layer);
      }
    });

    const nodeMap: Record<number, any> = {};
    (data.map_context?.nodes || []).forEach((n: any) => {
      nodeMap[n.id] = n;
    });

    const edgeLookup: Record<string, number> = {};
    // 1. Full mine road network (curved haul roads: open, congested, closed/restricted)
    (data.map_context?.edges || []).forEach((edge: any) => {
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
      const color = closed
        ? mapStyle.closedRoadColor
        : edge.congestion_level >= 0.7
        ? mapStyle.congestedRoadColor
        : mapStyle.openRoadColor;
      L.polyline(curvePts, {
        color,
        weight: closed ? mapStyle.roadWidth + 1 : mapStyle.roadWidth,
        opacity: closed ? 0.92 : 0.8,
        lineCap: "round",
        lineJoin: "round",
        dashArray: closed ? "8,6" : undefined,
      })
        .bindPopup(
          `<strong>${edge.edge_code}: ${edge.name}</strong><br/>Distance: ${edge.distance_km} km<br/>Speed: ${edge.current_speed_kmh}/${edge.max_speed_kmh} km/h<br/>Congestion: ${Math.round(
            (edge.congestion_level || 0) * 100
          )}%<br/>Status: ${closed ? "CLOSED / RESTRICTED" : edge.road_condition}`
        )
        .addTo(map);
    });

    // 2. Active curved haul route polyline
    const waypoints: any[] = data.navigation?.waypoints || [];
    if (waypoints.length >= 2) {
      const nodeIds = waypoints.map((w) => w.node_id).filter((id) => id != null);
      const routeCoords =
        nodeIds.length >= 2
          ? buildCurvedRoutePoints(nodeIds, nodeMap, edgeLookup)
          : waypoints.map((w) => [w.latitude, w.longitude] as [number, number]);
      const isAlt = Boolean(data.navigation?.is_alternative_route);
      L.polyline(routeCoords, {
        color: isAlt ? mapStyle.altRouteColor : mapStyle.activeRouteColor,
        weight: mapStyle.roadWidth + 2,
        opacity: 0.95,
        lineCap: "round",
        lineJoin: "round",
        className: "route-flow-line",
      })
        .bindPopup(
          `<strong>${isAlt ? "Detour Haul Route" : "Assigned Haul Route"}</strong><br/>Remaining: ${
            data.navigation?.remaining_distance_km
          } km • ETA: ${data.navigation?.estimated_arrival_min} min`
        )
        .addTo(map);
    }

    // 3. Intersections
    (data.map_context?.nodes || [])
      .filter((n: any) => n.is_intersection)
      .forEach((n: any) => {
        L.circleMarker([n.latitude, n.longitude], {
          radius: 5,
          color: "#0f1e36",
          weight: 1.5,
          fillColor: "#f59e0b",
          fillOpacity: 0.9,
        })
          .bindPopup(`<strong>Intersection ${n.node_code}</strong><br/>${n.name}`)
          .addTo(map);
      });

    // 4. Excavators (highlight active destination)
    const dest = data.destination;
    (data.map_context?.excavators || []).forEach((exc: any) => {
      const isDest = dest?.type === "excavator" && dest?.id === exc.id;
      const color = !exc.is_available ? "#dc2626" : "#16a34a";
      L.circleMarker([exc.latitude, exc.longitude], {
        radius: isDest ? 11 : 8,
        color: isDest ? "#0d9488" : "#0f1e36",
        weight: isDest ? 4 : 2,
        fillColor: color,
        fillOpacity: 0.95,
      })
        .bindPopup(
          `<strong>${exc.excavator_code}</strong><br/>${sanitizeDisplayText(exc.name)}<br/>Location: ${
            exc.location_name
          }<br/>Status: ${exc.status}<br/>Queue: ${exc.assigned_truck_count}/${exc.max_queue_capacity}`
        )
        .addTo(map);
    });

    // 5. Dump Sites
    (data.map_context?.dump_sites || []).forEach((ds: any) => {
      const isDest = dest?.type === "dump_site" && dest?.id === ds.id;
      L.circleMarker([ds.latitude, ds.longitude], {
        radius: isDest ? 11 : 8,
        color: isDest ? "#0d9488" : "#0f1e36",
        weight: isDest ? 4 : 2,
        fillColor: "#8b5cf6",
        fillOpacity: 0.92,
      })
        .bindPopup(
          `<strong>${ds.site_code}</strong><br/>${sanitizeDisplayText(ds.name)}<br/>Material: ${ds.material_type}`
        )
        .addTo(map);
    });

    // 6. Other & Nearby Trucks
    const seenCoords: Record<string, number> = {};
    (data.other_trucks || []).forEach((t: any) => {
      const key = `${t.latitude.toFixed(4)},${t.longitude.toFixed(4)}`;
      const idx = seenCoords[key] || 0;
      seenCoords[key] = idx + 1;
      const angle = idx * 0.9;
      const offset = idx === 0 ? 0 : 0.00022;
      const lat = t.latitude + Math.sin(angle) * offset;
      const lon = t.longitude + Math.cos(angle) * offset;

      const isWarningPeer =
        t.is_nearby && (t.movement_status === "approaching" || t.movement_status === "crossing");
      const fillColor =
        t.status === "Breakdown"
          ? "#dc2626"
          : isWarningPeer
          ? "#f59e0b"
          : t.is_nearby
          ? "#0284c7"
          : "#64748b";

      L.circleMarker([lat, lon], {
        radius: t.is_nearby ? 8 : 6,
        color: "#ffffff",
        weight: 2,
        fillColor,
        fillOpacity: 0.95,
      })
        .bindPopup(
          `<strong>${t.truck_code}</strong> (${t.distance_m} m away)<br/>Status: ${t.status}<br/>Movement: ${formatLabel(
            t.movement_status
          )} • ${t.current_speed_kmh} km/h ${t.direction_cardinal || ""}${
            t.is_stale ? "<br/>Telemetry: Stale" : ""
          }`
        )
        .addTo(map);
    });

    // 7. My Truck (bright blue)
    L.circleMarker([data.my_truck.latitude, data.my_truck.longitude], {
      radius: 10,
      color: "#ffffff",
      weight: 3,
      fillColor: "#2563eb",
      fillOpacity: 1,
    })
      .bindPopup(
        `<strong>${data.my_truck.truck_code}</strong><br/>Status: ${data.my_truck.status}<br/>Speed: ${
          data.my_truck.current_speed_kmh
        } km/h ${data.my_truck.direction_cardinal || ""}${
          data.my_truck.is_stale ? "<br/>Telemetry: Stale" : ""
        }`
      )
      .addTo(map);

    if (!hasFitBoundsRef.current) {
      const pts = collectAllPoints();
      if (pts.length > 0) {
        map.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 15 });
        hasFitBoundsRef.current = true;
      }
    }
  }, [data, mapStyle]);

  return (
    <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
      <div className="px-4 py-2.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50">
        <div className="text-xs font-semibold text-navy-900">
          Full Mine Road Network &amp; Live Traffic Map
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-blue-600 inline-block" /> You
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ backgroundColor: mapStyle.activeRouteColor }} /> Route
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ backgroundColor: mapStyle.congestedRoadColor }} /> Traffic/Int
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ backgroundColor: mapStyle.closedRoadColor }} /> Closed/Alert
          </span>
          <button
            type="button"
            onClick={centerOnMyTruck}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 text-navy-900 font-medium"
          >
            <Crosshair className="w-3 h-3" />
            Center
          </button>
          <button
            type="button"
            onClick={fitFullMine}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 text-navy-900 font-medium"
          >
            <Maximize2 className="w-3 h-3" />
            Full Mine
          </button>
        </div>
      </div>
      <div ref={mapRef} className="w-full h-[360px] md:h-[430px]" />
    </div>
  );
};
