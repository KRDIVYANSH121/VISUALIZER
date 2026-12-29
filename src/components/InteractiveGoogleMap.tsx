import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  APIProvider,
  APILoadingStatus,
  AdvancedMarker,
  Map as GoogleMap,
  Pin,
  useApiLoadingStatus,
  useMap,
} from '@vis.gl/react-google-maps';
import { AlertTriangle, Box, Crosshair, Globe, Layers, MapPin, Navigation, X } from 'lucide-react';
import {
  MODE_COLORS,
  MODE_LABELS,
  type ActivityMode,
  type DistanceUnit,
  type NetworkGraph,
  type ParsedTimeline,
  type TimelineVisit,
  type ViewProjection,
} from '../types/timeline';
import { buildNetworkGraph } from '../lib/networkGraph';

export type LiveMapType = 'hybrid' | 'satellite' | 'roadmap' | 'terrain';

interface InteractiveGoogleMapProps {
  timeline: ParsedTimeline;
  networkGraph?: NetworkGraph;
  progress: number;
  isPlaying: boolean;
  followCamera: boolean;
  onToggleFollow: () => void;
  showVisits: boolean;
  showAutoPopups: boolean;
  onToggleAutoPopups: () => void;
  showNetworkArcs?: boolean;
  colorByMode: boolean;
  accentColor: string;
  unit: DistanceUnit;
  mapType: LiveMapType;
  onMapTypeChange: (t: LiveMapType) => void;
  viewProjection?: ViewProjection;
  onViewProjectionChange?: (mode: ViewProjection) => void;
  activeVisitId: string | null;
  onSelectVisit: (visit: TimelineVisit | null) => void;
  renderFallback?: (reason: 'missing-key' | 'auth-failure') => React.ReactNode;
}

function formatDist(km: number, unit: DistanceUnit): string {
  const val = unit === 'mi' ? km * 0.621371 : km;
  return `${val < 10 ? val.toFixed(2) : val.toFixed(1)} ${unit}`;
}

function formatSpeed(kmh: number, unit: DistanceUnit): string {
  const val = unit === 'mi' ? kmh * 0.621371 : kmh;
  return `${Math.round(val)} ${unit === 'mi' ? 'mph' : 'km/h'}`;
}

function TimelineOverlayLayer({
  timeline,
  networkGraph,
  progress,
  followCamera,
  showVisits,
  showAutoPopups,
  showNetworkArcs = true,
  colorByMode,
  accentColor,
  unit,
  mapType,
  viewProjection = 'isometric-3d',
  activeVisitId,
  onSelectVisit,
}: Omit<
  InteractiveGoogleMapProps,
  'onToggleFollow' | 'onToggleAutoPopups' | 'onMapTypeChange' | 'onViewProjectionChange' | 'isPlaying' | 'renderFallback'
>) {
  const map = useMap();
  const ghostPolylineRef = useRef<google.maps.Polyline | null>(null);
  const segLinesRef = useRef<google.maps.Polyline[]>([]);
  const arcLinesRef = useRef<google.maps.Polyline[]>([]);
  const lastPanRef = useRef<number>(0);

  const graph = useMemo(() => networkGraph ?? buildNetworkGraph(timeline), [networkGraph, timeline]);
  const nodeById = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);

  const interpolatedHead = useMemo(() => {
    const pts = timeline.points;
    if (pts.length === 0) return null;
    const floatIdx = Math.max(0, Math.min(1, progress)) * (pts.length - 1);
    const idx = Math.floor(floatIdx);
    const nextIdx = Math.min(idx + 1, pts.length - 1);
    const frac = floatIdx - idx;
    const a = pts[idx];
    const b = pts[nextIdx];
    const lat = a.lat + (b.lat - a.lat) * frac;
    const lng = a.lng + (b.lng - a.lng) * frac;
    const angleDeg = (Math.atan2(b.lng - a.lng, b.lat - a.lat) * 180) / Math.PI;
    return {
      lat,
      lng,
      timestamp: a.timestamp + (b.timestamp - a.timestamp) * frac,
      speedKmh: a.speedKmh + (b.speedKmh - a.speedKmh) * frac,
      distKm: a.cumulativeDistanceKm + (b.cumulativeDistanceKm - a.cumulativeDistanceKm) * frac,
      mode: a.mode,
      angleDeg,
      idx,
    };
  }, [timeline.points, progress]);

  // Apply chosen map type & 3D isometric tilt/heading cleanly
  useEffect(() => {
    if (!map) return;
    map.setMapTypeId(mapType);
    const tilt = viewProjection === 'isometric-3d' ? 52 : 0;
    const heading = viewProjection === 'isometric-3d' ? -24 : 0;
    if (typeof map.moveCamera === 'function') {
      map.moveCamera({ tilt, heading });
    } else {
      map.setTilt(tilt);
      map.setHeading(heading);
    }
  }, [map, mapType, viewProjection]);

  // Fit bounds when a new timeline loads
  useEffect(() => {
    if (!map || timeline.points.length < 2) return;
    map.fitBounds(
      {
        south: timeline.bounds.minLat,
        west: timeline.bounds.minLng,
        north: timeline.bounds.maxLat,
        east: timeline.bounds.maxLng,
      },
      78
    );
  }, [map, timeline]);

  // Ghost full-path polyline
  useEffect(() => {
    if (!map) return;
    const line = new google.maps.Polyline({
      map,
      path: timeline.points.map((p) => ({ lat: p.lat, lng: p.lng })),
      strokeColor: '#cbd5e1',
      strokeOpacity: 0.28,
      strokeWeight: 2.5,
      geodesic: true,
      zIndex: 2,
    });
    ghostPolylineRef.current = line;
    return () => {
      line.setMap(null);
      ghostPolylineRef.current = null;
    };
  }, [map, timeline]);

  // Interconnected network arcs (violet/amber geodesic links between stops)
  useEffect(() => {
    for (const l of arcLinesRef.current) l.setMap(null);
    arcLinesRef.current = [];
    if (!map || !showNetworkArcs || graph.edges.length === 0) return;

    const created: google.maps.Polyline[] = [];
    for (const edge of graph.edges) {
      if (edge.kind === 'chronological') continue;
      const from = nodeById.get(edge.fromId);
      const to = nodeById.get(edge.toId);
      if (!from || !to) continue;
      created.push(
        new google.maps.Polyline({
          map,
          path: [
            { lat: from.lat, lng: from.lng },
            { lat: to.lat, lng: to.lng },
          ],
          strokeColor: edge.color,
          strokeOpacity: edge.kind === 'return' ? 0.58 : 0.42,
          strokeWeight: edge.kind === 'return' ? 2.6 : 1.8,
          geodesic: true,
          zIndex: 3,
        })
      );
    }
    arcLinesRef.current = created;
    return () => {
      for (const l of created) l.setMap(null);
      arcLinesRef.current = [];
    };
  }, [map, showNetworkArcs, graph.edges, nodeById]);

  // Segmented per-mode neon polylines + outer glow halos (recomputed cleanly only on chunk change)
  useEffect(() => {
    for (const l of segLinesRef.current) l.setMap(null);
    segLinesRef.current = [];
    if (!map || !interpolatedHead) return;

    const pts = timeline.points;
    const chunks: { mode: ActivityMode; path: { lat: number; lng: number }[] }[] = [];
    for (let i = 0; i <= interpolatedHead.idx; i++) {
      const p = pts[i];
      const prev = chunks[chunks.length - 1];
      if (!prev || (colorByMode && prev.mode !== p.mode)) {
        const startPath = prev ? [prev.path[prev.path.length - 1], { lat: p.lat, lng: p.lng }] : [{ lat: p.lat, lng: p.lng }];
        chunks.push({ mode: p.mode, path: startPath });
      } else {
        prev.path.push({ lat: p.lat, lng: p.lng });
      }
    }
    if (chunks.length > 0) {
      chunks[chunks.length - 1].path.push({ lat: interpolatedHead.lat, lng: interpolatedHead.lng });
    }

    const lines: google.maps.Polyline[] = [];
    for (const chunk of chunks) {
      if (chunk.path.length < 2) continue;
      const color = colorByMode ? MODE_COLORS[chunk.mode] : accentColor;
      // Soft outer halo
      lines.push(
        new google.maps.Polyline({
          map,
          path: chunk.path,
          strokeColor: color,
          strokeOpacity: 0.28,
          strokeWeight: 12,
          geodesic: true,
          zIndex: 5,
        })
      );
      // Crisp neon core
      lines.push(
        new google.maps.Polyline({
          map,
          path: chunk.path,
          strokeColor: color,
          strokeOpacity: 0.96,
          strokeWeight: 4.5,
          geodesic: true,
          zIndex: 7,
        })
      );
    }
    segLinesRef.current = lines;
    return () => {
      for (const l of lines) l.setMap(null);
      segLinesRef.current = [];
    };
  }, [map, timeline.points, interpolatedHead, colorByMode, accentColor]);

  // Smooth camera pan when following movement (throttled)
  useEffect(() => {
    if (!map || !followCamera || !interpolatedHead) return;
    const now = performance.now();
    if (now - lastPanRef.current < 180) return;
    lastPanRef.current = now;
    map.panTo({ lat: interpolatedHead.lat, lng: interpolatedHead.lng });
  }, [map, followCamera, interpolatedHead]);

  // Center on manually selected visit from sidebar
  useEffect(() => {
    if (!map || !activeVisitId) return;
    const v = timeline.visits.find((x) => x.id === activeVisitId);
    if (v) map.panTo({ lat: v.lat, lng: v.lng });
  }, [map, activeVisitId, timeline.visits]);

  const autoPopupVisit = useMemo(() => {
    if (!showAutoPopups || !interpolatedHead || timeline.visits.length === 0) return null;
    const totalDur = Math.max(timeline.durationMs, 1);
    const windowMs = Math.max(totalDur * 0.14, 10 * 60_000);
    let best: TimelineVisit | null = null;
    for (const v of timeline.visits) {
      if (v.startTime <= interpolatedHead.timestamp && interpolatedHead.timestamp - v.startTime <= windowMs) {
        best = v;
      }
    }
    return best;
  }, [showAutoPopups, interpolatedHead, timeline.visits, timeline.durationMs]);

  const displayedVisit = useMemo(() => {
    if (activeVisitId) return timeline.visits.find((v) => v.id === activeVisitId) ?? null;
    return autoPopupVisit;
  }, [activeVisitId, timeline.visits, autoPopupVisit]);

  const displayedNode = displayedVisit ? nodeById.get(displayedVisit.id) : null;
  const headColor = interpolatedHead ? (colorByMode ? MODE_COLORS[interpolatedHead.mode] : accentColor) : accentColor;

  return (
    <>
      {showVisits &&
        timeline.visits.map((visit, idx) => {
          const node = nodeById.get(visit.id);
          const isReached = !interpolatedHead || visit.startTime <= interpolatedHead.timestamp;
          const isHighlighted = displayedVisit?.id === visit.id;
          const pinColor = node?.accentColor ?? accentColor;
          return (
            <AdvancedMarker
              key={visit.id}
              position={{ lat: visit.lat, lng: visit.lng }}
              title={visit.label}
              zIndex={isHighlighted ? 25 : isReached ? 12 : 4}
              onClick={() => onSelectVisit(visit)}
            >
              <Pin
                background={isHighlighted ? pinColor : isReached ? '#090e1c' : '#1e293b'}
                borderColor={isHighlighted ? '#ffffff' : isReached ? pinColor : '#64748b'}
                glyphColor={isHighlighted ? '#06101b' : '#f8fafc'}
                glyphText={String(idx + 1)}
                scale={isHighlighted ? 1.04 : isReached ? 0.86 : 0.68}
              />
            </AdvancedMarker>
          );
        })}

      {interpolatedHead && (
        <AdvancedMarker
          position={{ lat: interpolatedHead.lat, lng: interpolatedHead.lng }}
          title={`Moving beacon (${MODE_LABELS[interpolatedHead.mode]})`}
          zIndex={30}
        >
          <div className="map-beacon-wrap" style={{ '--beacon-color': headColor } as React.CSSProperties}>
            <div className="map-beacon-pill">
              <span className="map-beacon-mode">{MODE_LABELS[interpolatedHead.mode]}</span>
              <span>{formatSpeed(interpolatedHead.speedKmh, unit)}</span>
              <span>·</span>
              <span>{formatDist(interpolatedHead.distKm, unit)}</span>
            </div>
            <div className="map-beacon">
              <span className="map-beacon-ring" />
              <span className="map-beacon-core" />
              <Navigation
                size={11}
                className="map-beacon-arrow"
                style={{ transform: `rotate(${interpolatedHead.angleDeg}deg)` }}
                fill="#06101b"
                color="#06101b"
              />
            </div>
          </div>
        </AdvancedMarker>
      )}

      {/* Dark Glassmorphic Floating Location Popup Card (replaces default white InfoWindow) */}
      {displayedVisit && (
        <AdvancedMarker
          position={{ lat: displayedVisit.lat, lng: displayedVisit.lng }}
          zIndex={40}
        >
          <div
            className="glass-popup-card map-floating-popup"
            style={{ borderColor: `${displayedNode?.accentColor ?? accentColor}99` }}
          >
            <div className="glass-popup-head">
              <span className="glass-popup-kind" style={{ color: displayedNode?.accentColor ?? accentColor }}>
                <MapPin size={11} /> {(displayedNode?.kind ?? 'stop').toUpperCase()} · #{(displayedNode?.index ?? 0) + 1}
              </span>
              <button
                type="button"
                className="glass-popup-close"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectVisit(null);
                }}
                aria-label="Close location popup"
              >
                <X size={13} />
              </button>
            </div>
            <h3>{displayedVisit.label}</h3>
            {displayedVisit.address && <p className="glass-popup-addr">{displayedVisit.address}</p>}
            <p className="glass-popup-meta">
              {new Date(displayedVisit.startTime).toLocaleString(undefined, {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })}{' '}
              · {displayedVisit.durationMinutes} min
              {displayedNode ? ` · ${displayedNode.degree} links` : ''}
            </p>
            <p className="glass-popup-coords">
              {displayedVisit.lat.toFixed(4)}, {displayedVisit.lng.toFixed(4)}
            </p>
          </div>
        </AdvancedMarker>
      )}
    </>
  );
}

const MAP_TYPES: { id: LiveMapType; label: string; icon: 'globe' | 'layers' }[] = [
  { id: 'hybrid', label: 'Earth Hybrid', icon: 'globe' },
  { id: 'satellite', label: 'Satellite', icon: 'globe' },
  { id: 'roadmap', label: '3D Dark', icon: 'layers' },
  { id: 'terrain', label: 'Terrain', icon: 'layers' },
];

function MapStatusWatcher({ onFailure }: { onFailure: (msg: string) => void }) {
  const status = useApiLoadingStatus();
  useEffect(() => {
    if (status === APILoadingStatus.AUTH_FAILURE) {
      onFailure('Google Maps authentication failed. Check API key restrictions.');
    } else if (status === APILoadingStatus.FAILED) {
      onFailure('Google Maps could not be reached from this network.');
    }
  }, [status, onFailure]);
  return null;
}

export function InteractiveGoogleMap(props: InteractiveGoogleMapProps) {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
  const mapId = import.meta.env.VITE_GOOGLE_MAPS_MAP_ID || 'DEMO_MAP_ID';
  const [authError, setAuthError] = useState<string | null>(null);
  const viewProjection = props.viewProjection ?? 'isometric-3d';

  useEffect(() => {
    const win = window as unknown as { gm_authFailure?: () => void };
    const prev = win.gm_authFailure;
    win.gm_authFailure = () => {
      setAuthError('Google Maps authentication failed. Check API key restrictions.');
      prev?.();
    };
    return () => {
      win.gm_authFailure = prev;
    };
  }, []);

  if (!apiKey || authError) {
    if (props.renderFallback) {
      return <>{props.renderFallback(authError ? 'auth-failure' : 'missing-key')}</>;
    }
    return (
      <div className="map-fallback-alert" role="alert">
        <AlertTriangle size={24} />
        <div>
          <h3>{authError ? 'Google Maps Authentication Error' : 'Google Maps Client Key Not Configured'}</h3>
          <p>{authError ?? 'Add VITE_GOOGLE_MAPS_API_KEY to your .env file to enable live Google Maps.'}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="interactive-map-shell">
      <APIProvider apiKey={apiKey} language="en">
        <MapStatusWatcher onFailure={setAuthError} />
        <div className="interactive-map-canvas">
          <GoogleMap
            defaultCenter={{ lat: props.timeline.bounds.centerLat, lng: props.timeline.bounds.centerLng }}
            defaultZoom={12}
            mapId={mapId}
            mapTypeId={props.mapType}
            colorScheme="DARK"
            gestureHandling="greedy"
            disableDefaultUI={false}
            mapTypeControl={false}
            streetViewControl={false}
            fullscreenControl={true}
            internalUsageAttributionIds={['gmp_git_agentskills_v1']}
            style={{ width: '100%', height: '100%' }}
          >
            <TimelineOverlayLayer
              timeline={props.timeline}
              networkGraph={props.networkGraph}
              progress={props.progress}
              followCamera={props.followCamera}
              showVisits={props.showVisits}
              showAutoPopups={props.showAutoPopups}
              showNetworkArcs={props.showNetworkArcs}
              colorByMode={props.colorByMode}
              accentColor={props.accentColor}
              unit={props.unit}
              mapType={props.mapType}
              viewProjection={viewProjection}
              activeVisitId={props.activeVisitId}
              onSelectVisit={props.onSelectVisit}
            />
          </GoogleMap>
        </div>
      </APIProvider>

      <div className="map-type-bar" role="group" aria-label="Google Map view style">
        {MAP_TYPES.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={props.mapType === t.id}
            className={`map-type-chip ${props.mapType === t.id ? 'is-active' : ''}`}
            onClick={() => props.onMapTypeChange(t.id)}
          >
            {t.icon === 'globe' ? <Globe size={13} /> : <Layers size={13} />}
            <span>{t.label}</span>
          </button>
        ))}
        {props.onViewProjectionChange && (
          <button
            type="button"
            aria-pressed={viewProjection === 'isometric-3d'}
            className={`map-type-chip ${viewProjection === 'isometric-3d' ? 'is-active' : ''}`}
            onClick={() =>
              props.onViewProjectionChange!(viewProjection === 'isometric-3d' ? 'flat-2d' : 'isometric-3d')
            }
            title="Toggle 3D isometric tilt and heading"
          >
            <Box size={13} />
            <span>{viewProjection === 'isometric-3d' ? '3D Tilt' : 'Flat 2D'}</span>
          </button>
        )}
      </div>

      <div className="map-bottom-pills">
        <button
          type="button"
          aria-pressed={props.followCamera}
          className={`map-follow-pill ${props.followCamera ? 'is-active' : ''}`}
          onClick={props.onToggleFollow}
        >
          <Crosshair size={14} />
          <span>{props.followCamera ? 'Following Movement' : 'Follow Movement'}</span>
        </button>
        <button
          type="button"
          aria-pressed={props.showAutoPopups}
          className={`map-follow-pill ${props.showAutoPopups ? 'is-active' : ''}`}
          onClick={props.onToggleAutoPopups}
        >
          <MapPin size={14} />
          <span>{props.showAutoPopups ? 'Auto Pop-ups: On' : 'Auto Pop-ups: Off'}</span>
        </button>
      </div>
    </div>
  );
}
