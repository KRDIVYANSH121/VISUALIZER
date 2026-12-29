import type {
  NetworkEdge,
  NetworkGraph,
  NetworkNode,
  NetworkNodeKind,
  ParsedTimeline,
  TimelineVisit,
} from '../types/timeline';
import { THEME } from './theme';
import { haversineKm } from './timelineParser';

const MAX_PROXIMITY_EDGES = 60;
const MAX_PROXIMITY_SCAN_NODES = 120;

function edgePairKey(a: string, b: string): string {
  return JSON.stringify(a < b ? [a, b] : [b, a]);
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function nodeAccentForKind(kind: NetworkNodeKind): string {
  switch (kind) {
    case 'origin':
      return THEME.accent.cyan;
    case 'destination':
      return THEME.accent.amber;
    case 'hub':
      return THEME.accent.violet;
    default:
      return THEME.accent.cyanSoft;
  }
}

/**
 * Derives an interconnected data-node topology graph from a parsed timeline.
 * Produces deduplicated chronological, return-loop, and proximity edges with
 * exact node degrees and normalized elevation values strictly within [0.15, 1.0].
 */
export function buildNetworkGraph(timeline: ParsedTimeline): NetworkGraph {
  const visits: TimelineVisit[] = Array.isArray(timeline.visits)
    ? [...timeline.visits].sort((a, b) => a.startTime - b.startTime)
    : [];

  if (visits.length === 0) {
    return { nodes: [], edges: [] };
  }

  if (visits.length === 1) {
    const v = visits[0];
    return {
      nodes: [
        {
          id: v.id,
          index: 0,
          lat: v.lat,
          lng: v.lng,
          label: v.label,
          address: v.address,
          startTime: v.startTime,
          endTime: v.endTime,
          durationMinutes: v.durationMinutes,
          elevation: 0.5,
          degree: 0,
          accentColor: THEME.accent.cyan,
          kind: 'origin',
        },
      ],
      edges: [],
    };
  }

  const n = visits.length;
  const bounds = timeline.bounds;
  const routeSpanKm = Math.max(
    haversineKm(bounds.minLat, bounds.minLng, bounds.maxLat, bounds.maxLng),
    0.5
  );

  const returnThresholdKm = Math.max(0.75, Math.min(8, routeSpanKm * 0.25));
  const proximityThresholdKm = Math.max(0.5, Math.min(5, routeSpanKm * 0.18));

  const edges: NetworkEdge[] = [];
  const seenPairs = new Set<string>();

  const addEdge = (
    fromIdx: number,
    toIdx: number,
    kind: NetworkEdge['kind'],
    weight: number,
    color: string,
    arcHeight: number
  ): boolean => {
    if (fromIdx === toIdx) return false;
    const fromId = visits[fromIdx].id;
    const toId = visits[toIdx].id;
    if (fromId === toId) return false;
    const pair = edgePairKey(fromId, toId);
    if (seenPairs.has(pair)) return false;
    seenPairs.add(pair);
    edges.push({
      id: `e-${kind}-${fromIdx}-${toIdx}`,
      fromId,
      toId,
      kind,
      weight: Number(clamp01(weight).toFixed(4)),
      color,
      arcHeight: Number(clamp01(arcHeight).toFixed(4)),
    });
    return true;
  };

  // 1. Chronological edges between consecutive visits
  for (let i = 0; i < n - 1; i++) {
    const a = visits[i];
    const b = visits[i + 1];
    const distKm = haversineKm(a.lat, a.lng, b.lat, b.lng);
    const weight = 0.45 + 0.55 * clamp01(distKm / routeSpanKm);
    const arcHeight = 0.24 + 0.44 * clamp01(distKm / Math.max(routeSpanKm, 1));
    const color = i % 2 === 0 ? THEME.accent.cyan : THEME.accent.cyanSoft;
    addEdge(i, i + 1, 'chronological', weight, color, arcHeight);
  }

  // 2. Return loop edge when the final stop ends near the origin (requires >= 3 stops)
  if (n >= 3) {
    const first = visits[0];
    const last = visits[n - 1];
    const closeDist = haversineKm(first.lat, first.lng, last.lat, last.lng);
    if (closeDist <= returnThresholdKm) {
      const proximityStrength = 1 - closeDist / returnThresholdKm;
      addEdge(
        n - 1,
        0,
        'return',
        0.65 + 0.3 * clamp01(proximityStrength),
        THEME.accent.amber,
        0.72
      );
    }
  }

  // 3. Proximity edges between non-adjacent visits (bounded scan to prevent O(n^2) spikes)
  const scanCount = Math.min(n, MAX_PROXIMITY_SCAN_NODES);
  const candidates: { i: number; j: number; distKm: number }[] = [];
  for (let i = 0; i < scanCount; i++) {
    const a = visits[i];
    for (let j = i + 2; j < scanCount; j++) {
      if (i === 0 && j === n - 1) continue;
      if (seenPairs.has(edgePairKey(a.id, visits[j].id))) continue;
      const distKm = haversineKm(a.lat, a.lng, visits[j].lat, visits[j].lng);
      if (distKm <= proximityThresholdKm) {
        candidates.push({ i, j, distKm });
      }
    }
  }

  candidates.sort((a, b) => a.distKm - b.distKm);
  let addedProximity = 0;
  for (const cand of candidates) {
    if (addedProximity >= MAX_PROXIMITY_EDGES) break;
    const strength = clamp01(1 - cand.distKm / proximityThresholdKm);
    const added = addEdge(
      cand.i,
      cand.j,
      'proximity',
      0.35 + 0.45 * strength,
      THEME.accent.violet,
      0.46 + 0.38 * strength
    );
    if (added) addedProximity += 1;
  }

  // Exact degree counts derived strictly from final deduplicated edges
  const degreeById = new Map<string, number>();
  for (const v of visits) {
    degreeById.set(v.id, 0);
  }
  for (const edge of edges) {
    degreeById.set(edge.fromId, (degreeById.get(edge.fromId) ?? 0) + 1);
    degreeById.set(edge.toId, (degreeById.get(edge.toId) ?? 0) + 1);
  }

  const durations = visits.map((v) => Math.max(0, v.durationMinutes));
  const minDuration = Math.min(...durations);
  const maxDuration = Math.max(...durations);
  const medianDuration = median(durations);
  const hubDwellThreshold = Math.max(20, medianDuration * 1.35);

  const degrees = visits.map((v) => degreeById.get(v.id) ?? 0);
  const minDegree = Math.min(...degrees);
  const maxDegree = Math.max(...degrees);

  const nodes: NetworkNode[] = visits.map((v, index) => {
    const degree = degreeById.get(v.id) ?? 0;
    const dur = Math.max(0, v.durationMinutes);

    let kind: NetworkNodeKind;
    if (index === 0) {
      kind = 'origin';
    } else if (index === n - 1) {
      kind = 'destination';
    } else if (degree >= 3 || dur >= hubDwellThreshold) {
      kind = 'hub';
    } else {
      kind = 'stop';
    }

    const dwellNorm = maxDuration > minDuration ? (dur - minDuration) / (maxDuration - minDuration) : 0.5;
    const degNorm = maxDegree > minDegree ? (degree - minDegree) / (maxDegree - minDegree) : 0.5;
    const score = clamp01(dwellNorm * 0.65 + degNorm * 0.35);
    const elevation = Number(Math.max(0.15, Math.min(1.0, 0.15 + score * 0.85)).toFixed(4));

    return {
      id: v.id,
      index,
      lat: v.lat,
      lng: v.lng,
      label: v.label,
      address: v.address,
      startTime: v.startTime,
      endTime: v.endTime,
      durationMinutes: v.durationMinutes,
      elevation,
      degree,
      accentColor: nodeAccentForKind(kind),
      kind,
    };
  });

  return { nodes, edges };
}
