export type BaseMapId = "satellite" | "topo" | "light" | "pit_grid";

export interface MapStyleConfig {
  baseMap: BaseMapId;
  openRoadColor: string;
  congestedRoadColor: string;
  closedRoadColor: string;
  activeRouteColor: string;
  altRouteColor: string;
  roadWidth: number;
  showBenchContours: boolean;
}

export const MAP_STYLE_STORAGE_KEY = "haulage_dispatch_map_style_v1";

export const DEFAULT_MAP_STYLE: MapStyleConfig = {
  baseMap: "satellite",
  openRoadColor: "#D6C5A9",
  congestedRoadColor: "#D97706",
  closedRoadColor: "#B91C1C",
  activeRouteColor: "#E05A47",
  altRouteColor: "#C2410C",
  roadWidth: 3,
  showBenchContours: false,
};

export const MAP_STYLE_PRESETS: Record<string, { label: string; style: Partial<MapStyleConfig> }> = {
  terracotta: {
    label: "Cream & Terracotta",
    style: {
      openRoadColor: "#D6C5A9",
      congestedRoadColor: "#D97706",
      closedRoadColor: "#B91C1C",
      activeRouteColor: "#8C4716",
      altRouteColor: "#C2410C",
    },
  },
  satellite_bright: {
    label: "Satellite Bright",
    style: {
      openRoadColor: "#F3E8D2",
      congestedRoadColor: "#FBBF24",
      closedRoadColor: "#EF4444",
      activeRouteColor: "#F97316",
      altRouteColor: "#FB923C",
    },
  },
  slate_contrast: {
    label: "High Contrast",
    style: {
      openRoadColor: "#94A3B8",
      congestedRoadColor: "#F59E0B",
      closedRoadColor: "#DC2626",
      activeRouteColor: "#0F766E",
      altRouteColor: "#EA580C",
    },
  },
};

export const BASE_MAP_LAYERS: Record<
  BaseMapId,
  { label: string; url: string | null; maxZoom: number }
> = {
  satellite: {
    label: "Satellite Imagery",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    maxZoom: 19,
  },
  topo: {
    label: "Terrain & Contours",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",
    maxZoom: 19,
  },
  light: {
    label: "Clean Street",
    url: "https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png",
    maxZoom: 19,
  },
  pit_grid: {
    label: "Pit Contour Grid",
    url: null,
    maxZoom: 18,
  },
};

export function loadMapStyle(): MapStyleConfig {
  try {
    const raw = window.localStorage.getItem(MAP_STYLE_STORAGE_KEY);
    if (!raw) return DEFAULT_MAP_STYLE;
    return { ...DEFAULT_MAP_STYLE, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_MAP_STYLE;
  }
}

export function saveMapStyle(style: MapStyleConfig): void {
  try {
    window.localStorage.setItem(MAP_STYLE_STORAGE_KEY, JSON.stringify(style));
    window.dispatchEvent(new CustomEvent("haulage-map-style-changed", { detail: style }));
  } catch {
    // Ignore storage quota errors
  }
}

export function buildCurvedEdgePoints(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  seedKey: number | string,
  segments = 18
): [number, number][] {
  const dLat = toLat - fromLat;
  const dLon = toLon - fromLon;
  const len = Math.hypot(dLat, dLon);
  if (len < 1e-7) {
    return [
      [fromLat, fromLon],
      [toLat, toLon],
    ];
  }

  // Subtle S-curve haul ramp geometry hugging pit bench contours
  const numericSeed =
    typeof seedKey === "number"
      ? seedKey
      : Array.from(String(seedKey)).reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const sign = numericSeed % 2 === 0 ? 1 : -1;
  const amp = 0.055 + (numericSeed % 4) * 0.015;
  const nx = -dLon / len;
  const ny = dLat / len;

  const p1Lat = fromLat + dLat * 0.33 + nx * len * amp * sign;
  const p1Lon = fromLon + dLon * 0.33 + ny * len * amp * sign;
  const p2Lat = fromLat + dLat * 0.67 - nx * len * amp * 0.7 * sign;
  const p2Lon = fromLon + dLon * 0.67 - ny * len * amp * 0.7 * sign;

  const pts: [number, number][] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const inv = 1 - t;
    const lat =
      inv * inv * inv * fromLat +
      3 * inv * inv * t * p1Lat +
      3 * inv * t * t * p2Lat +
      t * t * t * toLat;
    const lon =
      inv * inv * inv * fromLon +
      3 * inv * inv * t * p1Lon +
      3 * inv * t * t * p2Lon +
      t * t * t * toLon;
    pts.push([lat, lon]);
  }
  return pts;
}

export function buildCurvedRoutePoints(
  nodeIds: number[],
  nodeMap: Record<number, { latitude: number; longitude: number }>,
  edgeLookup?: Record<string, number>
): [number, number][] {
  const coords: [number, number][] = [];
  for (let i = 0; i < nodeIds.length - 1; i++) {
    const u = nodeIds[i];
    const v = nodeIds[i + 1];
    const n1 = nodeMap[u];
    const n2 = nodeMap[v];
    if (!n1 || !n2) continue;
    const canonicalKey = u < v ? `${u}-${v}` : `${v}-${u}`;
    const edgeSeed = edgeLookup?.[canonicalKey] ?? (Math.min(u, v) * 31 + Math.max(u, v));
    const segPts =
      u < v
        ? buildCurvedEdgePoints(n1.latitude, n1.longitude, n2.latitude, n2.longitude, edgeSeed)
        : buildCurvedEdgePoints(n2.latitude, n2.longitude, n1.latitude, n1.longitude, edgeSeed).reverse();
    if (coords.length > 0) {
      coords.push(...segPts.slice(1));
    } else {
      coords.push(...segPts);
    }
  }
  return coords;
}

export function projectPointOntoRoute(
  lat: number,
  lon: number,
  routePts: [number, number][]
): [number, number] {
  if (!routePts || routePts.length < 2) return [lat, lon];
  let bestLat = lat;
  let bestLon = lon;
  let bestDistSq = Infinity;
  for (let i = 0; i < routePts.length - 1; i++) {
    const [ax, ay] = routePts[i];
    const [bx, by] = routePts[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, ((lat - ax) * dx + (lon - ay) * dy) / lenSq)) : 0;
    const px = ax + t * dx;
    const py = ay + t * dy;
    const dSq = (lat - px) * (lat - px) + (lon - py) * (lon - py);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestLat = px;
      bestLon = py;
    }
  }
  // Snap to curve if truck is within ~350m of its route polyline
  return bestDistSq < 0.0035 * 0.0035 ? [bestLat, bestLon] : [lat, lon];
}
