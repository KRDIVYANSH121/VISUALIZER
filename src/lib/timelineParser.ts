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
const MAX_RAW_INPUT_CHARS = 100 * 1024 * 1024;
const MAX_RAW_POINTS = 500_000;
const MAX_SEGMENTS = 50_000;
const MAX_VISITS_RAW = 5_000;
const MAX_LABEL_LENGTH = 80;
const MAX_ADDRESS_LENGTH = 160;
const MAX_PLACE_ID_LENGTH = 128;
const MIN_TIMESTAMP_MS = Date.UTC(1970, 0, 1);
const MAX_TIMESTAMP_MS = Date.UTC(2100, 0, 1);

function sanitizeText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value
    .replace(/[\u0000-\u001F\u007F-\u009F\u061C\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  if (cleaned.length <= maxLength) return cleaned;
  const truncated = cleaned.slice(0, maxLength - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
  return `${truncated}…`;
}

function humanizeSemanticType(raw: string): string {
  const cleaned = sanitizeText(raw, MAX_LABEL_LENGTH * 2);
  if (!cleaned) return 'Stop';
  const words = cleaned
    .replace(/[_-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  return sanitizeText(words.join(' '), MAX_LABEL_LENGTH) ?? 'Stop';
}

function hasOwn(obj: object, key: string): boolean {
  return Object.hasOwn(obj, key);
}

const DECIMAL_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function toFiniteNumber(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/\u2212/g, '-');
    if (!DECIMAL_NUMBER_RE.test(cleaned)) return NaN;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const rawA =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const a = Math.min(1, Math.max(0, rawA));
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

function clampTimestamp(ms: number, fallback: number): number {
  if (!Number.isFinite(ms)) return fallback;
  if (ms < MIN_TIMESTAMP_MS || ms > MAX_TIMESTAMP_MS) return fallback;
  return ms;
}

const ISO_LIKE_DATE_RE =
  /^(?:\d{4}-\d{2}-\d{2}(?:[T\s].*)?|[A-Za-z]{3,9},?\s+\d{1,2}\b|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/;

function parseTimestamp(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Handle Unix seconds vs ms (1e11: year 5138 in seconds, 1973-03-03 in ms)
    const ms = value > 0 && value < 1e11 ? value * 1000 : value;
    return clampTimestamp(ms, fallback);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{10,13}$/.test(trimmed)) {
      const n = Number(trimmed);
      const ms = n < 1e11 ? n * 1000 : n;
      return clampTimestamp(ms, fallback);
    }
    if (!ISO_LIKE_DATE_RE.test(trimmed)) {
      return fallback;
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) {
      return clampTimestamp(parsed, fallback);
    }
  }
  return fallback;
}

function parseCoordComponent(token: string): { value: number; hemi?: 'N' | 'S' | 'E' | 'W' } | null {
  const m = /^([+-]?\d+(?:\.\d+)?)([NSEW])?$/i.exec(token.trim());
  if (!m) return null;
  const value = Number(m[1]);
  if (!Number.isFinite(value)) return null;
  const hemi = m[2] ? (m[2].toUpperCase() as 'N' | 'S' | 'E' | 'W') : undefined;
  return { value, hemi };
}

function parseLatLngString(input: unknown): { lat: number; lng: number } | null {
  if (typeof input !== 'string') return null;
  const clean = input
    .replace(/^geo:/i, '')
    .replace(/\u2212/g, '-')
    .replace(/°/g, '')
    .trim();
  const normalized = clean.replace(/(\d)\s+([NSEW])\b/gi, '$1$2');
  const parts = normalized.split(/[,\s]+/).filter(Boolean);
  if (parts.length < 2) return null;
  const first = parseCoordComponent(parts[0]);
  const second = parseCoordComponent(parts[1]);
  if (!first || !second) return null;

  if (first.hemi === 'E' || first.hemi === 'W' || second.hemi === 'N' || second.hemi === 'S') {
    return null;
  }

  let lat = first.value;
  let lng = second.value;
  if (first.hemi === 'S') lat = -Math.abs(lat);
  else if (first.hemi === 'N') lat = Math.abs(lat);
  if (second.hemi === 'W') lng = -Math.abs(lng);
  else if (second.hemi === 'E') lng = Math.abs(lng);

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
  const latE7 = toFiniteNumber(obj.latitudeE7);
  const lngE7 = toFiniteNumber(obj.longitudeE7);
  if (Number.isFinite(latE7) && Number.isFinite(lngE7)) {
    const lat = latE7 / 1e7;
    const lng = lngE7 / 1e7;
    if (isValidCoord(lat, lng)) return { lat, lng };
  }
  const lat = Number.isFinite(toFiniteNumber(obj.lat))
    ? toFiniteNumber(obj.lat)
    : toFiniteNumber(obj.latitude);
  const lng = Number.isFinite(toFiniteNumber(obj.lng))
    ? toFiniteNumber(obj.lng)
    : Number.isFinite(toFiniteNumber(obj.lon))
      ? toFiniteNumber(obj.lon)
      : toFiniteNumber(obj.longitude);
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
  const validCoordPoints = rawPoints.filter((p) => isValidCoord(p.lat, p.lng));
  const hasAccuracyLimit = accuracyLimitMeters !== undefined && Number.isFinite(accuracyLimitMeters);
  const filtered = validCoordPoints.filter((p) => {
    if (hasAccuracyLimit && p.accuracy !== undefined && p.accuracy > accuracyLimitMeters) return false;
    return true;
  });

  if (filtered.length < 2) {
    if (validCoordPoints.length >= 2 && hasAccuracyLimit) {
      throw new Error(
        `Accuracy filter (${accuracyLimitMeters}m) dropped ${validCoordPoints.length - filtered.length} of ${validCoordPoints.length} valid points, leaving fewer than 2 points to visualize.`
      );
    }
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
      label: sanitizeText(p.label, MAX_LABEL_LENGTH),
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
    sourceName: sanitizeText(sourceName, MAX_ADDRESS_LENGTH) ?? 'timeline.json',
    points,
    visits: visits
      .map((v) => ({
        ...v,
        label: sanitizeText(v.label, MAX_LABEL_LENGTH) ?? 'Stop',
        address: sanitizeText(v.address, MAX_ADDRESS_LENGTH),
        placeId: sanitizeText(v.placeId, MAX_PLACE_ID_LENGTH),
      }))
      .sort((a, b) => a.startTime - b.startTime)
      .slice(0, 200),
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
  if (typeof rawText !== 'string' || rawText.length > MAX_RAW_INPUT_CHARS) {
    throw new Error('Timeline JSON exceeds the maximum supported size (100 MB).');
  }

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

  const pushRawPoint = (pt: RawPoint) => {
    if (rawPoints.length < MAX_RAW_POINTS) {
      rawPoints.push(pt);
    }
  };

  const pushVisit = (visit: TimelineVisit) => {
    if (visits.length < MAX_VISITS_RAW) {
      visits.push(visit);
    }
  };

  // Format 1: New Google Maps On-Device Timeline.json (`semanticSegments`)
  if (
    data &&
    typeof data === 'object' &&
    hasOwn(data, 'semanticSegments') &&
    Array.isArray((data as { semanticSegments: unknown[] }).semanticSegments)
  ) {
    formatName = 'Google Timeline (On-Device)';
    const segments = (data as { semanticSegments: Record<string, unknown>[] }).semanticSegments;
    const segLimit = Math.min(segments.length, MAX_SEGMENTS);
    let seq = 0;

    for (let sIdx = 0; sIdx < segLimit; sIdx++) {
      if (rawPoints.length >= MAX_RAW_POINTS) break;
      const seg = segments[sIdx];
      if (!seg || typeof seg !== 'object') continue;
      const segStart = parseTimestamp(seg.startTime, baseTime + seq * 60_000);
      const segEnd = parseTimestamp(seg.endTime, segStart + 300_000);
      seq++;

      if (Array.isArray(seg.timelinePath)) {
        for (const item of seg.timelinePath as Record<string, unknown>[]) {
          if (rawPoints.length >= MAX_RAW_POINTS) break;
          if (!item || typeof item !== 'object') continue;
          const coord = parseLatLngString(item.point);
          if (coord) {
            pushRawPoint({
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
        if (startCoord) pushRawPoint({ ...startCoord, timestamp: segStart, mode });
        if (endCoord) pushRawPoint({ ...endCoord, timestamp: segEnd, mode });
      }

      if (seg.visit && typeof seg.visit === 'object') {
        const visit = seg.visit as Record<string, unknown>;
        const top = visit.topCandidate as Record<string, unknown> | undefined;
        const placeLoc = top?.placeLocation as Record<string, unknown> | undefined;
        const coord = parseLatLngString(placeLoc?.latLng);
        if (coord) {
          const durMin = Math.max(Math.round((segEnd - segStart) / 60_000), 1);
          const label =
            typeof top?.semanticType === 'string' && top.semanticType.trim() && top.semanticType.toUpperCase() !== 'UNKNOWN'
              ? humanizeSemanticType(top.semanticType)
              : `Stop ${visits.length + 1}`;
          const placeId = sanitizeText(top?.placeId, MAX_PLACE_ID_LENGTH);
          pushVisit({
            id: `v-${visits.length}`,
            lat: coord.lat,
            lng: coord.lng,
            startTime: segStart,
            endTime: segEnd,
            label,
            placeId,
            durationMinutes: durMin,
          });
          pushRawPoint({ ...coord, timestamp: segStart, mode: 'STATIONARY', label });
        }
      }
    }
  }
  // Format 2: Google Takeout Records.json (`locations`)
  else if (
    data &&
    typeof data === 'object' &&
    hasOwn(data, 'locations') &&
    Array.isArray((data as { locations: unknown[] }).locations)
  ) {
    formatName = 'Google Takeout Records';
    const locations = (data as { locations: Record<string, unknown>[] }).locations;
    const limit = Math.min(locations.length, MAX_RAW_POINTS);
    for (let i = 0; i < limit; i++) {
      const loc = locations[i];
      if (!loc || typeof loc !== 'object') continue;
      const coord = extractE7Point(loc);
      if (!coord) continue;
      const accuracyNum = toFiniteNumber(loc.accuracy);
      const accuracy = Number.isFinite(accuracyNum) ? accuracyNum : undefined;
      let mode: ActivityMode = 'UNKNOWN';
      if (Array.isArray(loc.activity) && loc.activity.length > 0) {
        const firstAct = loc.activity[0] as Record<string, unknown>;
        if (Array.isArray(firstAct?.activity) && firstAct.activity.length > 0) {
          const best = firstAct.activity[0] as Record<string, unknown>;
          mode = normalizeMode(best?.type);
        }
      }
      pushRawPoint({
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
    hasOwn(data, 'timelineObjects') &&
    Array.isArray((data as { timelineObjects: unknown[] }).timelineObjects)
  ) {
    formatName = 'Google Semantic Location History';
    const objects = (data as { timelineObjects: Record<string, unknown>[] }).timelineObjects;
    const limit = Math.min(objects.length, MAX_SEGMENTS);

    for (let oIdx = 0; oIdx < limit; oIdx++) {
      if (rawPoints.length >= MAX_RAW_POINTS) break;
      const obj = objects[oIdx];
      if (!obj || typeof obj !== 'object') continue;

      if (obj.activitySegment && typeof obj.activitySegment === 'object') {
        const seg = obj.activitySegment as Record<string, unknown>;
        const dur = seg.duration as Record<string, unknown> | undefined;
        const startTime = parseTimestamp(dur?.startTimestamp ?? dur?.startTimestampMs, baseTime);
        const endTime = parseTimestamp(dur?.endTimestamp ?? dur?.endTimestampMs, startTime + 300_000);
        const mode = normalizeMode(seg.activityType);

        const startCoord = extractE7Point(seg.startLocation as Record<string, unknown> | undefined);
        if (startCoord) pushRawPoint({ ...startCoord, timestamp: startTime, mode });

        const rawPath = seg.simplifiedRawPath as Record<string, unknown> | undefined;
        if (Array.isArray(rawPath?.points)) {
          const pts = rawPath.points as Record<string, unknown>[];
          for (let idx = 0; idx < pts.length && rawPoints.length < MAX_RAW_POINTS; idx++) {
            const pt = pts[idx];
            if (!pt || typeof pt !== 'object') continue;
            const c = extractE7Point(pt);
            if (!c) continue;
            const t = parseTimestamp(
              pt.timestamp ?? pt.timestampMs,
              startTime + ((endTime - startTime) * (idx + 1)) / (pts.length + 1)
            );
            pushRawPoint({ ...c, timestamp: t, mode });
          }
        } else {
          const wp = seg.waypointPath as Record<string, unknown> | undefined;
          if (Array.isArray(wp?.waypoints)) {
            const wps = wp.waypoints as Record<string, unknown>[];
            for (let idx = 0; idx < wps.length && rawPoints.length < MAX_RAW_POINTS; idx++) {
              const pt = wps[idx];
              if (!pt || typeof pt !== 'object') continue;
              const c = extractE7Point(pt);
              if (!c) continue;
              const t = startTime + ((endTime - startTime) * (idx + 1)) / (wps.length + 1);
              pushRawPoint({ ...c, timestamp: t, mode });
            }
          }
        }

        const endCoord = extractE7Point(seg.endLocation as Record<string, unknown> | undefined);
        if (endCoord) pushRawPoint({ ...endCoord, timestamp: endTime, mode });
      }

      if (obj.placeVisit && typeof obj.placeVisit === 'object') {
        const pv = obj.placeVisit as Record<string, unknown>;
        const loc = pv.location as Record<string, unknown> | undefined;
        const coord = extractE7Point(loc);
        const dur = pv.duration as Record<string, unknown> | undefined;
        const startTime = parseTimestamp(dur?.startTimestamp ?? dur?.startTimestampMs, baseTime);
        const endTime = parseTimestamp(dur?.endTimestamp ?? dur?.endTimestampMs, startTime + 900_000);
        if (coord) {
          const label = sanitizeText(loc?.name, MAX_LABEL_LENGTH) ?? `Stop ${visits.length + 1}`;
          const address = sanitizeText(loc?.address, MAX_ADDRESS_LENGTH);
          const placeId = sanitizeText(loc?.placeId, MAX_PLACE_ID_LENGTH);
          pushVisit({
            id: `v-${visits.length}`,
            lat: coord.lat,
            lng: coord.lng,
            startTime,
            endTime,
            label,
            address,
            placeId,
            durationMinutes: Math.max(Math.round((endTime - startTime) / 60_000), 1),
          });
          pushRawPoint({ ...coord, timestamp: startTime, mode: 'STATIONARY', label });
        }
      }
    }
  }
  // Format 4: GeoJSON (`FeatureCollection`, `Feature`, `LineString`, `MultiLineString`, `MultiPoint`, `Point`)
  else if (data && typeof data === 'object' && hasOwn(data, 'type')) {
    formatName = 'GeoJSON';
    const geo = data as Record<string, unknown>;
    const features =
      geo.type === 'FeatureCollection' && Array.isArray(geo.features)
        ? (geo.features as Record<string, unknown>[])
        : geo.type === 'Feature'
          ? [geo]
          : [{ geometry: geo, properties: {} }];

    let idxCounter = 0;
    const featLimit = Math.min(features.length, MAX_SEGMENTS);
    for (let fIdx = 0; fIdx < featLimit; fIdx++) {
      if (rawPoints.length >= MAX_RAW_POINTS) break;
      const f = features[fIdx];
      if (!f || typeof f !== 'object') continue;
      const geom = (f.geometry ?? f) as Record<string, unknown> | undefined;
      const props = (f.properties && typeof f.properties === 'object' ? f.properties : {}) as Record<string, unknown>;
      const times = Array.isArray(props.coordTimes) ? (props.coordTimes as unknown[]) : [];
      const mode = normalizeMode(props.mode ?? props.activityType ?? props.activity);
      const label = sanitizeText(props.name ?? props.label, MAX_LABEL_LENGTH);
      if (!geom || typeof geom !== 'object') continue;

      if (geom.type === 'LineString' && Array.isArray(geom.coordinates)) {
        const coords = geom.coordinates as unknown[];
        for (let i = 0; i < coords.length && rawPoints.length < MAX_RAW_POINTS; i++) {
          const c = coords[i];
          if (!Array.isArray(c) || c.length < 2) continue;
          const lng = toFiniteNumber(c[0]);
          const lat = toFiniteNumber(c[1]);
          if (isValidCoord(lat, lng)) {
            pushRawPoint({
              lat,
              lng,
              timestamp: parseTimestamp(times[i] ?? props.timestamp ?? props.time, baseTime + idxCounter++ * 20_000),
              mode,
              label: i === 0 ? label : undefined,
            });
          }
        }
      } else if (geom.type === 'MultiLineString' && Array.isArray(geom.coordinates)) {
        const lines = geom.coordinates as unknown[];
        for (let lIdx = 0; lIdx < lines.length && rawPoints.length < MAX_RAW_POINTS; lIdx++) {
          const line = lines[lIdx];
          if (!Array.isArray(line)) continue;
          const lineTimes = Array.isArray(times[lIdx]) ? (times[lIdx] as unknown[]) : [];
          for (let i = 0; i < line.length && rawPoints.length < MAX_RAW_POINTS; i++) {
            const c = line[i];
            if (!Array.isArray(c) || c.length < 2) continue;
            const lng = toFiniteNumber(c[0]);
            const lat = toFiniteNumber(c[1]);
            if (isValidCoord(lat, lng)) {
              pushRawPoint({
                lat,
                lng,
                timestamp: parseTimestamp(
                  lineTimes[i] ?? props.timestamp ?? props.time,
                  baseTime + idxCounter++ * 20_000
                ),
                mode,
                label: lIdx === 0 && i === 0 ? label : undefined,
              });
            }
          }
        }
      } else if (geom.type === 'MultiPoint' && Array.isArray(geom.coordinates)) {
        const coords = geom.coordinates as unknown[];
        for (let i = 0; i < coords.length && rawPoints.length < MAX_RAW_POINTS; i++) {
          const c = coords[i];
          if (!Array.isArray(c) || c.length < 2) continue;
          const lng = toFiniteNumber(c[0]);
          const lat = toFiniteNumber(c[1]);
          if (isValidCoord(lat, lng)) {
            pushRawPoint({
              lat,
              lng,
              timestamp: parseTimestamp(times[i], baseTime + idxCounter++ * 20_000),
              mode,
            });
          }
        }
      } else if (geom.type === 'Point' && Array.isArray(geom.coordinates)) {
        const c = geom.coordinates as unknown[];
        const lng = toFiniteNumber(c[0]);
        const lat = toFiniteNumber(c[1]);
        if (isValidCoord(lat, lng)) {
          const t = parseTimestamp(props.timestamp ?? props.time ?? props.date, baseTime + idxCounter++ * 60_000);
          pushRawPoint({ lat, lng, timestamp: t, mode, label });
          if (label) {
            pushVisit({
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
            .filter((k) => hasOwn(data, k))
            .map((k) => (data as Record<string, unknown>)[k])
            .find((v) => Array.isArray(v))
        : null;

    if (!arr || !Array.isArray(arr)) {
      throw new Error(
        'Unrecognized JSON structure. Expected Google Timeline.json (semanticSegments), Records.json (locations), Semantic Location History (timelineObjects), GeoJSON, or an array of { lat, lng, timestamp }.'
      );
    }

    formatName = 'Generic JSON Track';
    const limit = Math.min(arr.length, MAX_RAW_POINTS);
    for (let i = 0; i < limit; i++) {
      const item = arr[i];
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const coord = extractE7Point(rec);
      if (!coord) continue;
      const t = parseTimestamp(
        rec.timestamp ?? rec.timestampMs ?? rec.time ?? rec.date ?? rec.ts ?? rec.t,
        baseTime + i * 20_000
      );
      const mode = normalizeMode(rec.mode ?? rec.activity ?? rec.activityType ?? rec.type);
      const label = sanitizeText(rec.label ?? rec.name, MAX_LABEL_LENGTH);
      const accuracyNum = toFiniteNumber(rec.accuracy);
      pushRawPoint({
        lat: coord.lat,
        lng: coord.lng,
        timestamp: t,
        accuracy: Number.isFinite(accuracyNum) ? accuracyNum : undefined,
        mode,
        label,
      });
      if (label) {
        pushVisit({
          id: `v-${visits.length}`,
          lat: coord.lat,
          lng: coord.lng,
          startTime: t,
          endTime: t + 900_000,
          label,
          durationMinutes: 15,
        });
      }
    }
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
