import { describe, expect, test } from 'bun:test';
import {
  buildParsedTimeline,
  createSyntheticTestTrack,
  haversineKm,
  parseTimelineJson,
} from '../../src/lib/timelineParser';

describe('haversineKm', () => {
  test('returns 0 for identical points and never NaN for antipodal coordinates', () => {
    expect(haversineKm(28.6139, 77.209, 28.6139, 77.209)).toBeCloseTo(0, 8);
    const antipodal = haversineKm(0, 0, 0, 180);
    expect(Number.isFinite(antipodal)).toBe(true);
    expect(antipodal).toBeGreaterThan(20000);
    expect(antipodal).toBeLessThan(20040);

    const poles = haversineKm(85.05, 0, -85.05, 180);
    expect(Number.isFinite(poles)).toBe(true);
    expect(poles).toBeGreaterThan(18000);
  });
});

describe('parseTimelineJson — all 5 formats + extensions', () => {
  test('Format 1: On-Device semanticSegments with Unicode minus, NSEW, semanticType & placeId', () => {
    const payload = {
      semanticSegments: [
        {
          startTime: '2026-06-14T08:00:00Z',
          endTime: '2026-06-14T08:30:00Z',
          visit: {
            topCandidate: {
              semanticType: '\u202E\u0007INFERRED_HOME',
              placeId: 'ChIJ_test_place_123\u2066',
              placeLocation: { latLng: '28.6139° N, 77.2090° E' },
            },
          },
        },
        {
          startTime: '2026-06-14T08:30:00Z',
          endTime: '2026-06-14T08:45:00Z',
          activity: {
            topCandidate: { type: 'IN_PASSENGER_VEHICLE' },
            start: { latLng: '28.6139°, 77.2090°' },
            end: { latLng: '28.6300°, 77.2200°' },
          },
        },
        {
          startTime: '2026-06-14T08:45:00Z',
          endTime: '2026-06-14T09:00:00Z',
          timelinePath: [
            { point: '33.8688° S, 151.2093° E', time: '2026-06-14T08:50:00Z' },
            { point: '\u221233.8700°, 151.2150°', time: '2026-06-14T08:55:00Z' },
          ],
        },
      ],
    };

    const parsed = parseTimelineJson(JSON.stringify(payload), 'Timeline.json');
    expect(parsed.formatName).toBe('Google Timeline (On-Device)');
    expect(parsed.visits.length).toBe(1);
    expect(parsed.visits[0].label).toBe('Inferred Home');
    expect(parsed.visits[0].placeId).toBe('ChIJ_test_place_123');
    expect(parsed.points.some((p) => p.lat < -33)).toBe(true);
    expect(parsed.points.some((p) => p.mode === 'DRIVING')).toBe(true);
  });

  test('Format 2: Google Takeout Records.json with numeric and string E7 coordinates', () => {
    const payload = {
      locations: [
        {
          latitudeE7: 286139000,
          longitudeE7: 772090000,
          timestamp: '2026-06-14T07:00:00Z',
          accuracy: 12,
          activity: [{ activity: [{ type: 'WALKING', confidence: 90 }] }],
        },
        {
          latitudeE7: '286200000',
          longitudeE7: '772150000',
          timestampMs: '1781421000000',
          accuracy: '18',
          activity: [{ activity: [{ type: 'ON_BICYCLE', confidence: 85 }] }],
        },
      ],
    };

    const parsed = parseTimelineJson(JSON.stringify(payload), 'Records.json');
    expect(parsed.formatName).toBe('Google Takeout Records');
    expect(parsed.points.length).toBe(2);
    expect(parsed.points[0].mode).toBe('WALKING');
    expect(parsed.points[1].mode).toBe('CYCLING');
    expect(parsed.points[1].lat).toBeCloseTo(28.62, 4);
  });

  test('Format 3: Google Semantic Location History preserves sanitized placeId and address', () => {
    const longAddress = `${'A'.repeat(200)}\u0000\u202E`;
    const payload = {
      timelineObjects: [
        {
          placeVisit: {
            location: {
              latitudeE7: 286139000,
              longitudeE7: 772090000,
              name: `\u202A${'Hub'.repeat(40)}`,
              address: longAddress,
              placeId: 'place_semantic_001',
            },
            duration: {
              startTimestamp: '2026-06-14T09:00:00Z',
              endTimestamp: '2026-06-14T09:30:00Z',
            },
          },
        },
        {
          activitySegment: {
            activityType: 'SUBWAY',
            duration: {
              startTimestamp: '2026-06-14T09:30:00Z',
              endTimestamp: '2026-06-14T09:45:00Z',
            },
            startLocation: { latitudeE7: 286139000, longitudeE7: 772090000 },
            endLocation: { latitudeE7: 286350000, longitudeE7: 772250000 },
            simplifiedRawPath: {
              points: [{ latE7: 0, lngE7: 0, latitudeE7: 286250000, longitudeE7: 772180000 }],
            },
          },
        },
      ],
    };

    const parsed = parseTimelineJson(JSON.stringify(payload), 'semantic.json');
    expect(parsed.formatName).toBe('Google Semantic Location History');
    expect(parsed.visits.length).toBe(1);
    expect(parsed.visits[0].placeId).toBe('place_semantic_001');
    expect(parsed.visits[0].label.length).toBeLessThanOrEqual(80);
    expect(parsed.visits[0].label).not.toContain('\u202A');
    expect((parsed.visits[0].address ?? '').length).toBeLessThanOrEqual(160);
    expect(parsed.visits[0].address ?? '').not.toContain('\u0000');
    expect(parsed.visits[0].address ?? '').not.toContain('\u202E');
    expect(parsed.points.some((p) => p.mode === 'TRANSIT')).toBe(true);
  });

  test('Format 4: GeoJSON MultiLineString and Point', () => {
    const geo = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: 'Multi Route', mode: 'cycling' },
          geometry: {
            type: 'MultiLineString',
            coordinates: [
              [
                [77.2, 28.6],
                [77.21, 28.61],
              ],
              [
                [77.22, 28.62],
                [77.23, 28.63],
              ],
            ],
          },
        },
        {
          type: 'Feature',
          properties: { name: 'End Node', timestamp: '2026-06-14T11:00:00Z' },
          geometry: { type: 'Point', coordinates: [77.24, 28.64] },
        },
      ],
    };

    const parsed = parseTimelineJson(JSON.stringify(geo), 'route.geojson');
    expect(parsed.formatName).toBe('GeoJSON');
    expect(parsed.points.length).toBe(5);
    expect(parsed.visits.length).toBe(1);
    expect(parsed.visits[0].label).toBe('End Node');
  });

  test('Format 5: Generic JSON with string coordinates and out-of-range timestamps', () => {
    const payload = {
      track: [
        { lat: '28.6139', lng: '77.2090', timestamp: 1e20, label: 'Start\u0007\u202E' },
        { lat: '\u221233.8688', lng: '151.2093', timestamp: -1e15, label: 'Far' },
      ],
    };
    const parsed = parseTimelineJson(JSON.stringify(payload), 'generic.json');
    expect(parsed.formatName).toBe('Generic JSON Track');
    expect(parsed.points.length).toBe(2);
    for (const p of parsed.points) {
      expect(p.timestamp).toBeGreaterThanOrEqual(Date.UTC(1970, 0, 1));
      expect(p.timestamp).toBeLessThanOrEqual(Date.UTC(2100, 0, 1));
      expect(Number.isNaN(new Date(p.timestamp).getTime())).toBe(false);
    }
    expect(parsed.visits[0].label).toBe('Start');
  });
});

describe('parser security and error handling', () => {
  test('rejects invalid JSON, oversized input, and unrecognized structure', () => {
    expect(() => parseTimelineJson('{bad json')).toThrow('Invalid JSON');
    expect(() => parseTimelineJson('{}')).toThrow('Unrecognized JSON structure');
    expect(() => parseTimelineJson(' '.repeat(100 * 1024 * 1024 + 1))).toThrow('100 MB');
  });

  test('explains clearly when accuracy filter drops valid points', () => {
    expect(() =>
      buildParsedTimeline(
        [
          { lat: 28.6, lng: 77.2, timestamp: 1_700_000_000_000, accuracy: 5000, mode: 'WALKING' },
          { lat: 28.61, lng: 77.21, timestamp: 1_700_000_060_000, accuracy: 6000, mode: 'WALKING' },
        ],
        [],
        'Test',
        'test.json',
        1200
      )
    ).toThrow(/Accuracy filter \(1200m\) dropped 2 of 2/);
  });

  test('uses Object.hasOwn so __proto__ keys do not hijack format detection', () => {
    const raw = '{"__proto__":{"semanticSegments":[{"a":1}]},"points":[{"lat":28.6,"lng":77.2},{"lat":28.61,"lng":77.21}]}';
    const parsed = parseTimelineJson(raw, 'proto.json');
    expect(parsed.formatName).toBe('Generic JSON Track');
  });

  test('never splits UTF-16 surrogate pairs on truncation and strips C1/bidi marks', () => {
    const label = `${'A'.repeat(78)}😀Z\u200E\u200F\u061C\u200B\u0085`;
    const address = `${'B'.repeat(158)}🚀Z`;
    const placeId = `${'C'.repeat(126)}🔥Z`;
    const sourceName = `${'S'.repeat(158)}🌟X`;
    const parsed = parseTimelineJson(
      JSON.stringify({
        timelineObjects: [
          {
            placeVisit: {
              location: {
                latitudeE7: 286139000,
                longitudeE7: 772090000,
                name: label,
                address,
                placeId,
              },
              duration: { startTimestamp: '2026-06-14T09:00:00Z', endTimestamp: '2026-06-14T09:15:00Z' },
            },
          },
          {
            placeVisit: {
              location: {
                latitudeE7: 286200000,
                longitudeE7: 772150000,
                name: `${'P'.repeat(78)}🎯Q`,
              },
              duration: { startTimestamp: '2026-06-14T09:30:00Z', endTimestamp: '2026-06-14T09:45:00Z' },
            },
          },
        ],
      }),
      sourceName
    );
    const loneHigh = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/;
    expect(parsed.visits[0].label).not.toMatch(loneHigh);
    expect(parsed.visits[0].label).not.toMatch(/[\u200E\u200F\u061C\u200B\u0085]/);
    expect(parsed.visits[0].address ?? '').not.toMatch(loneHigh);
    expect(parsed.visits[0].placeId ?? '').not.toMatch(loneHigh);
    expect(parsed.sourceName).not.toMatch(loneHigh);
    expect(parsed.visits[1].label).not.toMatch(loneHigh);
  });

  test('rejects swapped hemisphere latLng strings and non-decimal coordinate literals', () => {
    expect(() =>
      parseTimelineJson(
        JSON.stringify({
          semanticSegments: [
            {
              startTime: '2026-06-14T08:00:00Z',
              endTime: '2026-06-14T08:10:00Z',
              timelinePath: [
                { point: '28.6139E, 77.2090N', time: '2026-06-14T08:01:00Z' },
                { point: '28.6200E, 77.2150N', time: '2026-06-14T08:05:00Z' },
              ],
            },
          ],
        })
      )
    ).toThrow(/at least 2 valid coordinate points/);

    expect(() =>
      parseTimelineJson(
        JSON.stringify([
          { lat: '0x10', lng: '77.2' },
          { lat: '0b1010', lng: '77.3' },
        ])
      )
    ).toThrow(/at least 2 valid coordinate points/);
  });

  test('handles 2001-era ms timestamps accurately and rejects bare numeric strings', () => {
    const pre2001SepMs = 999_907_200_000; // 2001-09-08T00:00:00.000Z
    const parsed = parseTimelineJson(
      JSON.stringify([
        { lat: 28.6, lng: 77.2, timestamp: pre2001SepMs },
        { lat: 28.61, lng: 77.21, timestamp: String(pre2001SepMs + 60_000) },
        { lat: 28.62, lng: 77.22, timestamp: '1' },
      ])
    );
    expect(parsed.points.some((p) => p.timestamp === pre2001SepMs)).toBe(true);
    expect(parsed.points.some((p) => p.timestamp === pre2001SepMs + 60_000)).toBe(true);
    expect(parsed.points.some((p) => p.timestamp === Date.UTC(2001, 0, 1))).toBe(false);
  });

  test('treats accuracyLimitMeters of 0 as an active filter', () => {
    expect(() =>
      buildParsedTimeline(
        [
          { lat: 28.6, lng: 77.2, timestamp: 1_700_000_000_000, accuracy: 5, mode: 'WALKING' },
          { lat: 28.61, lng: 77.21, timestamp: 1_700_000_060_000, accuracy: 10, mode: 'WALKING' },
        ],
        [],
        'Test',
        'test.json',
        0
      )
    ).toThrow(/Accuracy filter \(0m\) dropped 2 of 2/);
  });
});

describe('createSyntheticTestTrack', () => {
  test('produces deterministic New Delhi figure-8 track', () => {
    const a = createSyntheticTestTrack();
    const b = createSyntheticTestTrack();
    expect(a.points.length).toBe(181);
    expect(a.visits.length).toBe(5);
    expect(a.totalDistanceKm).toBeCloseTo(b.totalDistanceKm, 8);
    expect(a.bounds.centerLat).toBeCloseTo(28.6139, 1);
    expect(a.bounds.centerLng).toBeCloseTo(77.209, 1);
  });
});
