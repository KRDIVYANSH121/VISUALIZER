import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  Pin,
  useMap,
} from '@vis.gl/react-google-maps';
import { AlertTriangle, Crosshair, Globe, Layers, MapPin, Navigation } from 'lucide-react';
import {
  MODE_COLORS,
  MODE_LABELS,
  type DistanceUnit,
  type ParsedTimeline,
  type TimelineVisit,
} from '../types/timeline';

export type LiveMapType = 'hybrid' | 'satellite' | 'roadmap' | 'terrain';

interface InteractiveGoogleMapProps {
  timeline: ParsedTimeline;
  progress: number;
  isPlaying: boolean;
  followCamera: boolean;
  onToggleFollow: () => void;
  showVisits: boolean;
  showAutoPopups: boolean;
  onToggleAutoPopups: () => void;
  colorByMode: boolean;
  accentColor: string;
  unit: DistanceUnit;
  mapType: LiveMapType;
  onMapTypeChange: (t: LiveMapType) => void;
  activeVisitId: string | null;
  onSelectVisit: (visit: TimelineVisit | null) => void;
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
  progress,
  followCamera,
  showVisits,
  showAutoPopups,
  colorByMode,
  accentColor,
  unit,
  mapType,
  activeVisitId,
  onSelectVisit,
}: Omit<InteractiveGoogleMapProps, 'onToggleFollow' | 'onToggleAutoPopups' | 'onMapTypeChange' | 'isPlaying'>) {
  const map = useMap();
  const [manualVisit, setManualVisit] = useState<TimelineVisit | null>(null);
  const ghostPolylineRef = useRef<google.maps.Polyline | null>(null);
  const activePolylineRef = useRef<google.maps.Polyline | null>(null);
  const lastPanRef = useRef<number>(0);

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
    const dLat = b.lat - a.lat;
    const dLng = b.lng - a.lng;
    const angleDeg = (Math.atan2(dLng, dLat) * 180) / Math.PI;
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

  // Apply chosen map type (hybrid/satellite/roadmap/terrain) without reloading map
  useEffect(() => {
    if (!map) return;
    map.setMapTypeId(mapType);
  }, [map, mapType]);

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
      72
    );
    setManualVisit(null);
  }, [map, timeline]);

  // Ghost full-path polyline (dashed look via subtle white/slate line)
  useEffect(() => {
    if (!map) return;
    const line = new google.maps.Polyline({
      map,
      path: timeline.points.map((p) => ({ lat: p.lat, lng: p.lng })),
      strokeColor: '#ffffff',
      strokeOpacity: 0.35,
      strokeWeight: 3,
      geodesic: true,
      zIndex: 2,
    });
    ghostPolylineRef.current = line;
    return () => {
      line.setMap(null);
      ghostPolylineRef.current = null;
    };
  }, [map, timeline]);

  // Progressive glowing active trail polyline
  useEffect(() => {
    if (!map || !interpolatedHead) return;
    const path = timeline.points.slice(0, interpolatedHead.idx + 1).map((p) => ({ lat: p.lat, lng: p.lng }));
    path.push({ lat: interpolatedHead.lat, lng: interpolatedHead.lng });
    const strokeColor = colorByMode ? MODE_COLORS[interpolatedHead.mode] : accentColor;

    if (!activePolylineRef.current) {
      activePolylineRef.current = new google.maps.Polyline({
        map,
        path,
        strokeColor,
        strokeOpacity: 0.96,
        strokeWeight: 5.5,
        geodesic: true,
        zIndex: 6,
      });
    } else {
      activePolylineRef.current.setOptions({ path, strokeColor });
    }
  }, [map, timeline.points, interpolatedHead, colorByMode, accentColor]);

  useEffect(() => {
    return () => {
      activePolylineRef.current?.setMap(null);
      activePolylineRef.current = null;
    };
  }, []);

  // Automatically identify the most recent important stop near the beacon for auto pop-ups
  const autoPopupVisit = useMemo(() => {
    if (!showAutoPopups || !interpolatedHead || timeline.visits.length === 0) return null;
    const totalDur = Math.max(timeline.durationMs, 1);
    const windowMs = Math.max(totalDur * 0.14, 10 * 60_000);
    // Find latest visit whose startTime <= current timestamp and within active popup window
    let best: TimelineVisit | null = null;
    for (const v of timeline.visits) {
      if (v.startTime <= interpolatedHead.timestamp && interpolatedHead.timestamp - v.startTime <= windowMs) {
        best = v;
      }
    }
    return best;
  }, [showAutoPopups, interpolatedHead, timeline.visits, timeline.durationMs]);

  const displayedVisit = useMemo(() => {
    if (manualVisit) return manualVisit;
    if (activeVisitId) return timeline.visits.find((v) => v.id === activeVisitId) ?? null;
    return autoPopupVisit;
  }, [manualVisit, activeVisitId, timeline.visits, autoPopupVisit]);

  // Smoothly pan camera to follow beacon (throttled so movement stays fluid)
  useEffect(() => {
    if (!map || !followCamera || !interpolatedHead) return;
    const now = performance.now();
    if (now - lastPanRef.current < 180) return;
    lastPanRef.current = now;
    map.panTo({ lat: interpolatedHead.lat, lng: interpolatedHead.lng });
  }, [map, followCamera, interpolatedHead]);

  // Pan to manually selected visit when clicked from sidebar
  useEffect(() => {
    if (!map || !activeVisitId) return;
    const v = timeline.visits.find((x) => x.id === activeVisitId);
    if (v) map.panTo({ lat: v.lat, lng: v.lng });
  }, [map, activeVisitId, timeline.visits]);

  const headColor = interpolatedHead ? (colorByMode ? MODE_COLORS[interpolatedHead.mode] : accentColor) : accentColor;

  return (
    <>
      {showVisits &&
        timeline.visits.map((visit, idx) => {
          const isReached = !interpolatedHead || visit.startTime <= interpolatedHead.timestamp;
          const isHighlighted = displayedVisit?.id === visit.id;
          return (
            <AdvancedMarker
              key={visit.id}
              position={{ lat: visit.lat, lng: visit.lng }}
              title={visit.label}
              zIndex={isHighlighted ? 25 : isReached ? 12 : 4}
              onClick={() => {
                setManualVisit(visit);
                onSelectVisit(visit);
              }}
            >
              <Pin
                background={isHighlighted ? headColor : isReached ? '#0f172a' : '#1e293b'}
                borderColor={isHighlighted ? '#ffffff' : isReached ? accentColor : '#64748b'}
                glyphColor={isHighlighted ? '#06101b' : '#f8fafc'}
                glyphText={String(idx + 1)}
                scale={isHighlighted ? 1.02 : isReached ? 0.86 : 0.68}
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

      {displayedVisit && (
        <InfoWindow
          position={{ lat: displayedVisit.lat, lng: displayedVisit.lng }}
          pixelOffset={[0, -34]}
          headerDisabled={false}
          onCloseClick={() => {
            setManualVisit(null);
            onSelectVisit(null);
          }}
        >
          <div className="map-infowindow">
            <div className="map-infowindow-badge">
              <MapPin size={12} /> Important Location
            </div>
            <h3>{displayedVisit.label}</h3>
            {displayedVisit.address && <p>{displayedVisit.address}</p>}
            <p className="map-infowindow-meta">
              {new Date(displayedVisit.startTime).toLocaleString(undefined, {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })}{' '}
              · {displayedVisit.durationMinutes} min stay
            </p>
            <p className="map-infowindow-coords">
              {displayedVisit.lat.toFixed(4)}, {displayedVisit.lng.toFixed(4)}
            </p>
          </div>
        </InfoWindow>
      )}
    </>
  );
}

const MAP_TYPES: { id: LiveMapType; label: string; icon: 'globe' | 'layers' }[] = [
  { id: 'hybrid', label: 'Earth Hybrid', icon: 'globe' },
  { id: 'satellite', label: 'Satellite', icon: 'globe' },
  { id: 'roadmap', label: 'Dark Map', icon: 'layers' },
  { id: 'terrain', label: 'Terrain', icon: 'layers' },
];

export function InteractiveGoogleMap(props: InteractiveGoogleMapProps) {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
  const mapId = import.meta.env.VITE_GOOGLE_MAPS_MAP_ID || 'DEMO_MAP_ID';
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    const win = window as unknown as { gm_authFailure?: () => void };
    const prev = win.gm_authFailure;
    win.gm_authFailure = () => {
      setAuthError(
        'Google Maps authentication failed. Check VITE_GOOGLE_MAPS_API_KEY referrer restrictions and enabled APIs.'
      );
      prev?.();
    };
    return () => {
      win.gm_authFailure = prev;
    };
  }, []);

  if (!apiKey || authError) {
    return (
      <div className="map-fallback-alert" role="alert">
        <AlertTriangle size={24} />
        <div>
          <h3>{authError ? 'Google Maps Authentication Error' : 'Google Maps Client Key Not Configured'}</h3>
          <p>
            {authError ??
              'Add VITE_GOOGLE_MAPS_API_KEY to your .env file to enable the live interactive Google Map.'}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="interactive-map-shell">
      <APIProvider apiKey={apiKey} language="en">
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
              progress={props.progress}
              followCamera={props.followCamera}
              showVisits={props.showVisits}
              showAutoPopups={props.showAutoPopups}
              colorByMode={props.colorByMode}
              accentColor={props.accentColor}
              unit={props.unit}
              mapType={props.mapType}
              activeVisitId={props.activeVisitId}
              onSelectVisit={props.onSelectVisit}
            />
          </GoogleMap>
        </div>
      </APIProvider>

      {/* Free Google Maps / Earth-style Hybrid switcher */}
      <div className="map-type-bar" role="group" aria-label="Google Map view style">
        {MAP_TYPES.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`map-type-chip ${props.mapType === t.id ? 'is-active' : ''}`}
            onClick={() => props.onMapTypeChange(t.id)}
          >
            {t.icon === 'globe' ? <Globe size={13} /> : <Layers size={13} />}
            <span>{t.label}</span>
          </button>
        ))}
      </div>

      {/* Follow Camera & Auto-Popup Controls */}
      <div className="map-bottom-pills">
        <button
          type="button"
          className={`map-follow-pill ${props.followCamera ? 'is-active' : ''}`}
          onClick={props.onToggleFollow}
          title="Automatically pan the Google Map to follow the moving beacon"
        >
          <Crosshair size={14} />
          <span>{props.followCamera ? 'Following Movement' : 'Follow Movement'}</span>
        </button>
        <button
          type="button"
          className={`map-follow-pill ${props.showAutoPopups ? 'is-active' : ''}`}
          onClick={props.onToggleAutoPopups}
          title="Automatically open location pop-ups as the beacon reaches stops"
        >
          <MapPin size={14} />
          <span>{props.showAutoPopups ? 'Auto Pop-ups: On' : 'Auto Pop-ups: Off'}</span>
        </button>
      </div>
    </div>
  );
}
