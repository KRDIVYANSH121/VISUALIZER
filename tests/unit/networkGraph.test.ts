import { describe, expect, test } from 'bun:test';
import { buildNetworkGraph } from '../../src/lib/networkGraph';
import { THEME } from '../../src/lib/theme';
import { createSyntheticTestTrack } from '../../src/lib/timelineParser';
import type { ParsedTimeline, TimelineVisit } from '../../src/types/timeline';

function makeTimeline(visits: TimelineVisit[]): ParsedTimeline {
  const lats = visits.length ? visits.map((v) => v.lat) : [28.61];
  const lngs = visits.length ? visits.map((v) => v.lng) : [77.2];
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);

  return {
    formatName: 'Test',
    sourceName: 'test.json',
    points: [],
    visits,
    bounds: {
      minLat,
      maxLat,
      minLng,
      maxLng,
      centerLat: (minLat + maxLat) / 2,
      centerLng: (minLng + maxLng) / 2,
    },
    startTime: 0,
    endTime: 1000,
    totalDistanceKm: 10,
    maxSpeedKmh: 40,
    avgSpeedKmh: 20,
    durationMs: 1000,
    modeBreakdown: [],
    rawPointCount: 0,
  };
}

describe('buildNetworkGraph', () => {
  test('returns empty graph when timeline has no visits', () => {
    const graph = buildNetworkGraph(makeTimeline([]));
    expect(graph.nodes).toEqual([]);
    expect(graph.edges).toEqual([]);
  });

  test('returns single origin node with degree 0 and no edges', () => {
    const graph = buildNetworkGraph(
      makeTimeline([
        {
          id: 'solo',
          lat: 28.6139,
          lng: 77.209,
          startTime: 1000,
          endTime: 2000,
          label: 'Only Stop',
          durationMinutes: 15,
        },
      ])
    );
    expect(graph.nodes.length).toBe(1);
    expect(graph.edges.length).toBe(0);
    expect(graph.nodes[0].kind).toBe('origin');
    expect(graph.nodes[0].degree).toBe(0);
    expect(graph.nodes[0].elevation).toBeGreaterThanOrEqual(0.15);
    expect(graph.nodes[0].elevation).toBeLessThanOrEqual(1.0);
    expect(graph.nodes[0].accentColor).toBe(THEME.accent.cyan);
  });

  test('derives origin, hub, stop, destination, return loop, and deduplicated proximity edges', () => {
    const visits: TimelineVisit[] = [
      { id: 'v0', lat: 28.610, lng: 77.200, startTime: 100, endTime: 200, label: 'Origin', durationMinutes: 10 },
      { id: 'v1', lat: 28.620, lng: 77.210, startTime: 300, endTime: 400, label: 'Hub A', durationMinutes: 90 },
      { id: 'v2', lat: 28.650, lng: 77.250, startTime: 500, endTime: 600, label: 'Stop B', durationMinutes: 10 },
      { id: 'v3', lat: 28.6205, lng: 77.2105, startTime: 700, endTime: 800, label: 'Near Hub A', durationMinutes: 12 },
      { id: 'v4', lat: 28.6104, lng: 77.2004, startTime: 900, endTime: 1000, label: 'Return', durationMinutes: 10 },
    ];

    const graph = buildNetworkGraph(makeTimeline(visits));
    expect(graph.nodes.length).toBe(5);
    expect(graph.nodes[0].kind).toBe('origin');
    expect(graph.nodes[4].kind).toBe('destination');
    expect(graph.nodes[1].kind).toBe('hub');
    expect(graph.nodes[2].kind).toBe('stop');

    expect(graph.edges.some((e) => e.kind === 'chronological')).toBe(true);
    expect(graph.edges.some((e) => e.kind === 'return')).toBe(true);
    expect(graph.edges.some((e) => e.kind === 'proximity')).toBe(true);

    // Ensure no duplicate undirected pairs
    const pairKeys = graph.edges.map((e) => (e.fromId < e.toId ? `${e.fromId}::${e.toId}` : `${e.toId}::${e.fromId}`));
    expect(new Set(pairKeys).size).toBe(pairKeys.length);

    // Verify exact degree counts against final edges
    for (const node of graph.nodes) {
      const incident = graph.edges.filter((e) => e.fromId === node.id || e.toId === node.id).length;
      expect(node.degree).toBe(incident);
      expect(node.elevation).toBeGreaterThanOrEqual(0.15);
      expect(node.elevation).toBeLessThanOrEqual(1.0);
    }

    // Accent colors match theme
    expect(graph.nodes[0].accentColor).toBe(THEME.accent.cyan);
    expect(graph.nodes[1].accentColor).toBe(THEME.accent.violet);
    expect(graph.nodes[4].accentColor).toBe(THEME.accent.amber);
  });

  test('sorts unsorted visits chronologically', () => {
    const graph = buildNetworkGraph(
      makeTimeline([
        { id: 'late', lat: 28.62, lng: 77.22, startTime: 5000, endTime: 6000, label: 'End', durationMinutes: 5 },
        { id: 'early', lat: 28.61, lng: 77.21, startTime: 1000, endTime: 2000, label: 'Start', durationMinutes: 5 },
      ])
    );
    expect(graph.nodes[0].id).toBe('early');
    expect(graph.nodes[0].kind).toBe('origin');
    expect(graph.nodes[1].id).toBe('late');
    expect(graph.nodes[1].kind).toBe('destination');
  });

  test('builds valid graph from createSyntheticTestTrack()', () => {
    const track = createSyntheticTestTrack();
    const graph = buildNetworkGraph(track);
    expect(graph.nodes.length).toBe(5);
    expect(graph.edges.length).toBeGreaterThanOrEqual(4);
    expect(graph.nodes.every((n) => n.elevation >= 0.15 && n.elevation <= 1.0)).toBe(true);
    expect(graph.edges.every((e) => e.weight >= 0 && e.weight <= 1 && e.arcHeight >= 0 && e.arcHeight <= 1)).toBe(true);
  });

  test('prevents self-loops on duplicate visit IDs', () => {
    const graph = buildNetworkGraph(
      makeTimeline([
        { id: 'dup', lat: 28.61, lng: 77.21, startTime: 1000, endTime: 2000, label: 'First', durationMinutes: 10 },
        { id: 'dup', lat: 28.62, lng: 77.22, startTime: 3000, endTime: 4000, label: 'Second', durationMinutes: 10 },
      ])
    );
    expect(graph.edges.every((e) => e.fromId !== e.toId)).toBe(true);
    expect(graph.edges.length).toBe(0);
    expect(graph.nodes.every((n) => n.degree === 0)).toBe(true);
  });

  test('avoids :: delimiter collisions in edge deduplication keys', () => {
    const graph = buildNetworkGraph(
      makeTimeline([
        { id: 'a::b', lat: 28.61, lng: 77.21, startTime: 100, endTime: 200, label: 'One', durationMinutes: 10 },
        { id: 'c', lat: 28.71, lng: 77.31, startTime: 300, endTime: 400, label: 'Two', durationMinutes: 10 },
        { id: 'a', lat: 28.81, lng: 77.41, startTime: 500, endTime: 600, label: 'Three', durationMinutes: 10 },
        { id: 'b::c', lat: 28.91, lng: 77.51, startTime: 700, endTime: 800, label: 'Four', durationMinutes: 10 },
      ])
    );
    const chronoEdges = graph.edges.filter((e) => e.kind === 'chronological');
    expect(chronoEdges.length).toBe(3);
  });
});
