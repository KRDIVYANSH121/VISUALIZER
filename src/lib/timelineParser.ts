import type {
  ActivityMode,
  ModeBreakdownItem,
  ParsedTimeline,
  TimelineBounds,
  TimelinePoint,
  TimelineVisit,
} from '../types/timeline';

const EARTH_RADIUS_KM = 6371;
const MAX_RENDER_POINTS = 4500;

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isValidCoord(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 85.05 &&
    Math.abs(lng) <= 180 &&
    !(lat === 0 && lng === 0)
  );
}

function parseTimestamp(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Handle Unix seconds vs ms
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{10,13}$/.test(trimmed)) {
      const n = Number(trimmed);
      return n < 1e12 ? n * 1000 : n;
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function parseLatLngString(input: unknown): { lat: number; lng: number } | null {
  if (typeof input !== 'string') return null;
  const clean = input.replace(/^geo:/i, '').replace(/°/g, '').trim();
  const parts = clean.split(/[,\s]+/).filter(Boolean);
  if (parts.length < 2) return null;
  const lat = Number(parts[0]);
  const lng = Number(parts[1]);
  return isValidCoord(lat, lng) ? { lat, lng } : null;
}

function normalizeMode(raw: unknown): ActivityMode {
  if (typeof raw !== 'string') return 'UNKNOWN';
  const u = raw.toUpperCase();
  if (u.includes('WALK') || u.includes('RUN') || u.includes('FOOT') || u.includes('HIKE')) return 'WALKING';
  if (u.includes('CYCL') || u.includes('BIKE') || u.includes('BICYC')) return 'CYCLING';
  if (
    u.includes('DRIV') ||
    u.includes('PASSENGER') ||
    u.includes('CAR') ||
    u.includes('MOTOR') ||
    u.includes('VEHICLE') ||
    u.includes('TAXI')
  ) {
    return 'DRIVING';
  }
  if (
    u.includes('TRAIN') ||
    u.includes('SUBWAY') ||
    u.includes('BUS') ||
    u.includes('TRAM') ||
    u.includes('METRO') ||
    u.includes('TRANSIT') ||
    u.includes('FERRY') ||
    u.includes('RAIL')
  ) {
    return 'TRANSIT';
  }
  if (u.includes('FLY') || u.includes('FLIGHT') || u.includes('AIR')) return 'FLYING';
  if (u.includes('STILL') || u.includes('STATIONARY')) return 'STATIONARY';
  return 'UNKNOWN';
}

interface RawPoint {
  lat: number;
  lng: number;
  timestamp: number;
  accuracy?: number;
  mode: ActivityMode;
  label?: string;
}

function extractE7Point(obj: Record<string, unknown> | undefined): { lat: number; lng: number } | null {
  if (!obj) return null;
  const latE7 = obj.latitudeE7;
  const lngE7 = obj.longitudeE7;
  if (typeof latE7 === 'number' && typeof lngE7 === 'number') {
    const lat = latE7 / 1e7;
    const lng = lngE7 / 1e7;
    if (isValidCoord(lat, lng)) return { lat, lng };
  }
  const lat = typeof obj.lat === 'number' ? obj.lat : typeof obj.latitude === 'number' ? obj.latitude : NaN;
  const lng =
    typeof obj.lng === 'number'
      ? obj.lng
      : typeof obj.lon === 'number'
        ? obj.lon
        : typeof obj.longitude === 'number'
          ? obj.longitude
          : NaN;
  if (isValidCoord(lat, lng)) return { lat, lng };
  return null;
}

function inferModeFromSpeed(speedKmh: number): ActivityMode {
  if (speedKmh < 1.5) return 'STATIONARY';
  if (speedKmh <= 8.5) return 'WALKING';
  if (speedKmh <= 26) return 'CYCLING';
  if (speedKmh <= 145) return 'DRIVING';
  return 'FLYING';
}

function downsample<T>(items: T[], maxItems: number): T[] {
  if (items.length <= maxItems) return items;
  const result: T[] = [];
  const step = (items.length - 1) / (maxItems - 1);
  for (let i = 0; i < maxItems; i++) {
    result.push(items[Math.round(i * step)]);
  }
  return result;
}

export function buildParsedTimeline(
  rawPoints: RawPoint[],
  visits: TimelineVisit[],
  formatName: string,
  sourceName: string,
  accuracyLimitMeters?: number
): ParsedTimeline {
  const filtered = rawPoints.filter((p) => {
    if (!isValidCoord(p.lat, p.lng)) return false;
    if (accuracyLimitMeters && p.accuracy !== undefined && p.accuracy > accuracyLimitMeters) return false;
    return true;
  });

  if (filtered.length < 2) {
    throw new Error('Timeline data needs at least 2 valid coordinate points (lat/lng) to visualize.');
  }

  filtered.sort((a, b) => a.timestamp - b.timestamp);

  // Deduplicate identical consecutive points within ~2 meters and same second
  const deduped: RawPoint[] = [];
  for (const p of filtered) {
    const prev = deduped[deduped.length - 1];
    if (!prev) {
      deduped.push(p);
      continue;
    }
    const dist = haversineKm(prev.lat, prev.lng, p.lat, p.lng);
    if (dist > 0.002 || Math.abs(p.timestamp - prev.timestamp) >= 1000) {
      deduped.push(p);
    }
  }

  const sampled = downsample(deduped.length >= 2 ? deduped : filtered, MAX_RENDER_POINTS);

  let cumulativeDistanceKm = 0;
  let maxSpeedKmh = 0;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;

  const modeTotals: Record<ActivityMode, { distanceKm: number; pointCount: number }> = {
    WALKING: { distanceKm: 0, pointCount: 0 },
    CYCLING: { distanceKm: 0, pointCount: 0 },
    DRIVING: { distanceKm: 0, pointCount: 0 },
    TRANSIT: { distanceKm: 0, pointCount: 0 },
    FLYING: { distanceKm: 0, pointCount: 0 },
    STATIONARY: { distanceKm: 0, pointCount: 0 },
    UNKNOWN: { distanceKm: 0, pointCount: 0 },
  };

  const points: TimelinePoint[] = sampled.map((p, idx) => {
    let speedKmh = 0;
    let mode = p.mode;
    let segDist = 0;

    if (idx > 0) {
      const prev = sampled[idx - 1];
      segDist = haversineKm(prev.lat, prev.lng, p.lat, p.lng);
      const dtHours = Math.max((p.timestamp - prev.timestamp) / 3_600_000, 0);
      if (dtHours > 0 && dtHours < 24) {
        const rawSpeed = segDist / dtHours;
        // Guard against impossible GPS spikes (> 1100 km/h)
        speedKmh = rawSpeed <= 1100 ? rawSpeed : 0;
      }
      if (mode === 'UNKNOWN' && speedKmh > 0) {
        mode = inferModeFromSpeed(speedKmh);
      }
      // Only accumulate distance for reasonable GPS jumps
      if (segDist <= 2500) {
        cumulativeDistanceKm += segDist;
      }
      if (speedKmh > maxSpeedKmh && speedKmh <= 1050) {
        maxSpeedKmh = speedKmh;
      }
    }

    minLat = Math.min(minLat, p.lat);
    maxLat = Math.max(maxLat, p.lat);
    minLng = Math.min(minLng, p.lng);
    maxLng = Math.max(maxLng, p.lng);

    modeTotals[mode].distanceKm += segDist <= 2500 ? segDist : 0;
    modeTotals[mode].pointCount += 1;

    return {
      lat: p.lat,
      lng: p.lng,
      timestamp: p.timestamp,
      accuracy: p.accuracy,
      mode,
      speedKmh,
      cumulativeDistanceKm,
      label: p.label,
    };
  });

  const startTime = points[0].timestamp;
  const endTime = points[points.length - 1].timestamp;
  const durationMs = Math.max(endTime - startTime, 0);
  const avgSpeedKmh = durationMs > 0 ? Math.min(cumulativeDistanceKm / (durationMs / 3_600_000), 1050) : 0;

  const bounds: TimelineBounds = {
    minLat,
    maxLat,
    minLng,
    maxLng,
    centerLat: (minLat + maxLat) / 2,
    centerLng: (minLng + maxLng) / 2,
  };

  const totalForPct = Math.max(cumulativeDistanceKm, 0.001);
  const modeBreakdown: ModeBreakdownItem[] = (Object.entries(modeTotals) as [ActivityMode, { distanceKm: number; pointCount: number }][])
    .filter(([, val]) => val.pointCount > 0)
    .map(([mode, val]) => ({
      mode,
      distanceKm: val.distanceKm,
      pointCount: val.pointCount,
      percentage: (val.distanceKm / totalForPct) * 100,
    }))
    .sort((a, b) => b.distanceKm - a.distanceKm || b.pointCount - a.pointCount);

  return {
    formatName,
    sourceName,
    points,
    visits: visits.sort((a, b) => a.startTime - b.startTime).slice(0, 200),
    bounds,
    startTime,
    endTime,
    totalDistanceKm: cumulativeDistanceKm,
    maxSpeedKmh,
    avgSpeedKmh,
    durationMs,
    modeBreakdown,
    rawPointCount: rawPoints.length,
  };
}

export function parseTimelineJson(rawText: string, sourceName = 'timeline.json', accuracyLimitMeters = 1200): ParsedTimeline {
  let data: unknown;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error('Invalid JSON file. Please verify the file is valid JSON.');
  }

  const rawPoints: RawPoint[] = [];
  const visits: TimelineVisit[] = [];
  let formatName = 'Custom JSON';
  const baseTime = Date.now() - 3600_000 * 6;

  // Format 1: New Google Maps On-Device Timeline.json (`semanticSegments`)
  if (data && typeof data === 'object' && 'semanticSegments' in data && Array.isArray((data as { semanticSegments: unknown[] }).semanticSegments)) {
    formatName = 'Google Timeline (On-Device)';
    const segments = (data as { semanticSegments: Record<string, unknown>[] }).semanticSegments;
    let seq = 0;

    for (const seg of segments) {
      const segStart = parseTimestamp(seg.startTime, baseTime + seq * 60_000);
      const segEnd = parseTimestamp(seg.endTime, segStart + 300_000);
      seq++;

      if (Array.isArray(seg.timelinePath)) {
        for (const item of seg.timelinePath as Record<string, unknown>[]) {
          const coord = parseLatLngString(item.point);
          if (coord) {
            rawPoints.push({
              lat: coord.lat,
              lng: coord.lng,
              timestamp: parseTimestamp(item.time, segStart),
              mode: 'UNKNOWN',
            });
          }
        }
      }

      if (seg.activity && typeof seg.activity === 'object') {
        const act = seg.activity as Record<string, unknown>;
        const top = act.topCandidate as Record<string, unknown> | undefined;
        const mode = normalizeMode(top?.type);
        const startObj = act.start as Record<string, unknown> | undefined;
        const endObj = act.end as Record<string, unknown> | undefined;
        const startCoord = parseLatLngString(startObj?.latLng);
        const endCoord = parseLatLngString(endObj?.latLng);
        if (startCoord) rawPoints.push({ ...startCoord, timestamp: segStart, mode });
        if (endCoord) rawPoints.push({ ...endCoord, timestamp: segEnd, mode });
      }

      if (seg.visit && typeof seg.visit === 'object') {
        const visit = seg.visit as Record<string, unknown>;
        const top = visit.topCandidate as Record<string, unknown> | undefined;
        const placeLoc = top?.placeLocation as Record<string, unknown> | undefined;
        const coord = parseLatLngString(placeLoc?.latLng);
        if (coord) {
          const durMin = Math.max(Math.round((segEnd - segStart) / 60_000), 1);
          const label =
            typeof top?.semanticType === 'string' && top.semanticType !== 'UNKNOWN'
              ? top.semanticType.replace(/_/g, ' ')
              : `Stop ${visits.length + 1}`;
          visits.push({
            id: `v-${visits.length}`,
            lat: coord.lat,
            lng: coord.lng,
            startTime: segStart,
            endTime: segEnd,
            label,
            durationMinutes: durMin,
          });
          rawPoints.push({ ...coord, timestamp: segStart, mode: 'STATIONARY', label });
        }
      }
    }
  }
  // Format 2: Google Takeout Records.json (`locations`)
  else if (data && typeof data === 'object' && 'locations' in data && Array.isArray((data as { locations: unknown[] }).locations)) {
    formatName = 'Google Takeout Records';
    const locations = (data as { locations: Record<string, unknown>[] }).locations;
    for (let i = 0; i < locations.length; i++) {
      const loc = locations[i];
      const coord = extractE7Point(loc);
      if (!coord) continue;
      const accuracy = typeof loc.accuracy === 'number' ? loc.accuracy : undefined;
      let mode: ActivityMode = 'UNKNOWN';
      if (Array.isArray(loc.activity) && loc.activity.length > 0) {
        const firstAct = loc.activity[0] as Record<string, unknown>;
        if (Array.isArray(firstAct?.activity) && firstAct.activity.length > 0) {
          const best = firstAct.activity[0] as Record<string, unknown>;
          mode = normalizeMode(best?.type);
        }
      }
      rawPoints.push({
        lat: coord.lat,
        lng: coord.lng,
        timestamp: parseTimestamp(loc.timestamp ?? loc.timestampMs, baseTime + i * 15_000),
        accuracy,
        mode,
      });
    }
  }
  // Format 3: Google Takeout Semantic Location History (`timelineObjects`)
  else if (
    data &&
    typeof data === 'object' &&
    'timelineObjects' in data &&
    Array.isArray((data as { timelineObjects: unknown[] }).timelineObjects)
  ) {
    formatName = 'Google Semantic Location History';
    const objects = (data as { timelineObjects: Record<string, unknown>[] }).timelineObjects;

    for (const obj of objects) {
      if (obj.activitySegment && typeof obj.activitySegment === 'object') {
        const seg = obj.activitySegment as Record<string, unknown>;
        const dur = seg.duration as Record<string, unknown> | undefined;
        const startTime = parseTimestamp(dur?.startTimestamp ?? dur?.startTimestampMs, baseTime);
        const endTime = parseTimestamp(dur?.endTimestamp ?? dur?.endTimestampMs, startTime + 300_000);
        const mode = normalizeMode(seg.activityType);

        const startCoord = extractE7Point(seg.startLocation as Record<string, unknown> | undefined);
        if (startCoord) rawPoints.push({ ...startCoord, timestamp: startTime, mode });

        const rawPath = seg.simplifiedRawPath as Record<string, unknown> | undefined;
        if (Array.isArray(rawPath?.points)) {
          const pts = rawPath.points as Record<string, unknown>[];
          pts.forEach((pt, idx) => {
            const c = extractE7Point(pt);
            if (!c) return;
            const t = parseTimestamp(
              pt.timestamp ?? pt.timestampMs,
              startTime + ((endTime - startTime) * (idx + 1)) / (pts.length + 1)
            );
            rawPoints.push({ ...c, timestamp: t, mode });
          });
        } else {
          const wp = seg.waypointPath as Record<string, unknown> | undefined;
          if (Array.isArray(wp?.waypoints)) {
            const wps = wp.waypoints as Record<string, unknown>[];
            wps.forEach((pt, idx) => {
              const c = extractE7Point(pt);
              if (!c) return;
              const t = startTime + ((endTime - startTime) * (idx + 1)) / (wps.length + 1);
              rawPoints.push({ ...c, timestamp: t, mode });
            });
          }
        }

        const endCoord = extractE7Point(seg.endLocation as Record<string, unknown> | undefined);
        if (endCoord) rawPoints.push({ ...endCoord, timestamp: endTime, mode });
      }

      if (obj.placeVisit && typeof obj.placeVisit === 'object') {
        const pv = obj.placeVisit as Record<string, unknown>;
        const loc = pv.location as Record<string, unknown> | undefined;
        const coord = extractE7Point(loc);
        const dur = pv.duration as Record<string, unknown> | undefined;
        const startTime = parseTimestamp(dur?.startTimestamp ?? dur?.startTimestampMs, baseTime);
        const endTime = parseTimestamp(dur?.endTimestamp ?? dur?.endTimestampMs, startTime + 900_000);
        if (coord) {
          const label =
            typeof loc?.name === 'string' && loc.name.trim() ? loc.name.trim() : `Stop ${visits.length + 1}`;
          visits.push({
            id: `v-${visits.length}`,
            lat: coord.lat,
            lng: coord.lng,
            startTime,
            endTime,
            label,
            address: typeof loc?.address === 'string' ? loc.address : undefined,
            durationMinutes: Math.max(Math.round((endTime - startTime) / 60_000), 1),
          });
          rawPoints.push({ ...coord, timestamp: startTime, mode: 'STATIONARY', label });
        }
      }
    }
  }
  // Format 4: GeoJSON (`FeatureCollection`, `Feature`, `LineString`, `MultiPoint`)
  else if (data && typeof data === 'object' && 'type' in data) {
    formatName = 'GeoJSON';
    const geo = data as Record<string, unknown>;
    const features =
      geo.type === 'FeatureCollection' && Array.isArray(geo.features)
        ? (geo.features as Record<string, unknown>[])
        : geo.type === 'Feature'
          ? [geo]
          : [{ geometry: geo, properties: {} }];

    let idxCounter = 0;
    for (const f of features) {
      const geom = (f.geometry ?? f) as Record<string, unknown> | undefined;
      const props = (f.properties ?? {}) as Record<string, unknown>;
      const times = Array.isArray(props.coordTimes) ? (props.coordTimes as unknown[]) : [];
      const mode = normalizeMode(props.mode ?? props.activityType ?? props.activity);
      const label = typeof props.name === 'string' ? props.name : typeof props.label === 'string' ? props.label : undefined;
      if (!geom) continue;

      if (geom.type === 'LineString' && Array.isArray(geom.coordinates)) {
        (geom.coordinates as unknown[]).forEach((c, i) => {
          if (!Array.isArray(c) || c.length < 2) return;
          const lng = Number(c[0]);
          const lat = Number(c[1]);
          if (isValidCoord(lat, lng)) {
            rawPoints.push({
              lat,
              lng,
              timestamp: parseTimestamp(times[i] ?? props.timestamp ?? props.time, baseTime + idxCounter++ * 20_000),
              mode,
              label: i === 0 ? label : undefined,
            });
          }
        });
      } else if (geom.type === 'MultiPoint' && Array.isArray(geom.coordinates)) {
        (geom.coordinates as unknown[]).forEach((c, i) => {
          if (!Array.isArray(c) || c.length < 2) return;
          const lng = Number(c[0]);
          const lat = Number(c[1]);
          if (isValidCoord(lat, lng)) {
            rawPoints.push({
              lat,
              lng,
              timestamp: parseTimestamp(times[i], baseTime + idxCounter++ * 20_000),
              mode,
            });
          }
        });
      } else if (geom.type === 'Point' && Array.isArray(geom.coordinates)) {
        const c = geom.coordinates as unknown[];
        const lng = Number(c[0]);
        const lat = Number(c[1]);
        if (isValidCoord(lat, lng)) {
          const t = parseTimestamp(props.timestamp ?? props.time ?? props.date, baseTime + idxCounter++ * 60_000);
          rawPoints.push({ lat, lng, timestamp: t, mode, label });
          if (label) {
            visits.push({
              id: `v-${visits.length}`,
              lat,
              lng,
              startTime: t,
              endTime: t + 600_000,
              label,
              durationMinutes: 10,
            });
          }
        }
      }
    }
  }
  // Format 5: Generic JSON Array or `{ points/data/track/coordinates: [...] }`
  else {
    const arr = Array.isArray(data)
      ? data
      : data && typeof data === 'object'
        ? (['points', 'data', 'track', 'coordinates', 'timeline', 'items', 'records'] as const)
            .map((k) => (data as Record<string, unknown>)[k])
            .find((v) => Array.isArray(v))
        : null;

    if (!arr || !Array.isArray(arr)) {
      throw new Error(
        'Unrecognized JSON structure. Expected Google Timeline.json (semanticSegments), Records.json (locations), Semantic Location History (timelineObjects), GeoJSON, or an array of { lat, lng, timestamp }.'
      );
    }

    formatName = 'Generic JSON Track';
    arr.forEach((item, i) => {
      if (!item || typeof item !== 'object') return;
      const rec = item as Record<string, unknown>;
      const coord = extractE7Point(rec);
      if (!coord) return;
      const t = parseTimestamp(rec.timestamp ?? rec.timestampMs ?? rec.time ?? rec.date ?? rec.ts ?? rec.t, baseTime + i * 20_000);
      const mode = normalizeMode(rec.mode ?? rec.activity ?? rec.activityType ?? rec.type);
      const label = typeof rec.label === 'string' ? rec.label : typeof rec.name === 'string' ? rec.name : undefined;
      rawPoints.push({
        lat: coord.lat,
        lng: coord.lng,
        timestamp: t,
        accuracy: typeof rec.accuracy === 'number' ? rec.accuracy : undefined,
        mode,
        label,
      });
      if (label) {
        visits.push({
          id: `v-${visits.length}`,
          lat: coord.lat,
          lng: coord.lng,
          startTime: t,
          endTime: t + 900_000,
          label,
          durationMinutes: 15,
        });
      }
    });
  }

  return buildParsedTimeline(rawPoints, visits, formatName, sourceName, accuracyLimitMeters);
}

/**
 * Generates a clearly labeled synthetic GPS test track using pure mathematical curves
 * (no fabricated real-world business names, addresses, or ratings).
 */
export function createSyntheticTestTrack(): ParsedTimeline {
  const startMs = Date.UTC(2026, 5, 14, 7, 30, 0);
  const centerLat = 28.6139;
  const centerLng = 77.209;
  const totalSteps = 180;

  const rawPoints: RawPoint[] = [];
  const visits: TimelineVisit[] = [];

  const modes: { end: number; mode: ActivityMode; label: string }[] = [
    { end: 0.25, mode: 'WALKING', label: 'Checkpoint A' },
    { end: 0.55, mode: 'CYCLING', label: 'Checkpoint B' },
    { end: 0.85, mode: 'DRIVING', label: 'Checkpoint C' },
    { end: 1.0, mode: 'TRANSIT', label: 'Finish' },
  ];

  for (let i = 0; i <= totalSteps; i++) {
    const t = i / totalSteps;
    const angle = t * Math.PI * 2;
    // Smooth figure-8 / lissajous test pattern around center
    const lat = centerLat + Math.sin(angle) * 0.042 + Math.sin(angle * 2) * 0.014;
    const lng = centerLng + Math.cos(angle) * 0.056 + Math.sin(angle * 3) * 0.01;
    const timestamp = startMs + i * 75_000;
    const seg = modes.find((m) => t <= m.end) ?? modes[modes.length - 1];

    rawPoints.push({
      lat,
      lng,
      timestamp,
      accuracy: 8,
      mode: seg.mode,
    });

    if (i === 0 || i === 45 || i === 100 || i === 150 || i === totalSteps) {
      const idxLabel =
        i === 0
          ? 'Start'
          : i === 45
            ? 'Checkpoint A'
            : i === 100
              ? 'Checkpoint B'
              : i === 150
                ? 'Checkpoint C'
                : 'Finish';
      visits.push({
        id: `demo-v-${i}`,
        lat,
        lng,
        startTime: timestamp,
        endTime: timestamp + 600_000,
        label: idxLabel,
        durationMinutes: i === 0 || i === totalSteps ? 10 : 18,
      });
    }
  }

  return buildParsedTimeline(
    rawPoints,
    visits,
    'Synthetic GPS Test Track',
    'demo-gps-pattern.json'
  );
}
