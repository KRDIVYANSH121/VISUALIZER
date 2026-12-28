import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  Pin,
  useMap,
} from '@vis.gl/react-google-maps';
import { AlertTriangle, Crosshair } from 'lucide-react';
import {
  MODE_COLORS,
  MODE_LABELS,
  type ParsedTimeline,
  type TimelineVisit,
} from '../types/timeline';

interface InteractiveGoogleMapProps {
  timeline: ParsedTimeline;
  progress: number;
  followCamera: boolean;
  onToggleFollow: () => void;
  showVisits: boolean;
  colorByMode: boolean;
  accentColor: string;
}

function TimelineOverlayLayer({
  timeline,
  progress,
  followCamera,
  showVisits,
  colorByMode,
  accentColor,
}: Omit<InteractiveGoogleMapProps, 'onToggleFollow'>) {
  const map = useMap();
  const [selectedVisit, setSelectedVisit] = useState<TimelineVisit | null>(null);
  const ghostPolylineRef = useRef<google.maps.Polyline | null>(null);
  const activePolylineRef = useRef<google.maps.Polyline | null>(null);

  const interpolatedHead = useMemo(() => {
    const pts = timeline.points;
    if (pts.length === 0) return null;
    const floatIdx = Math.max(0, Math.min(1, progress)) * (pts.length - 1);
    const idx = Math.floor(floatIdx);
    const nextIdx = Math.min(idx + 1, pts.length - 1);
    const frac = floatIdx - idx;
    const a = pts[idx];
    const b = pts[nextIdx];
    return {
      lat: a.lat + (b.lat - a.lat) * frac,
      lng: a.lng + (b.lng - a.lng) * frac,
      timestamp: a.timestamp + (b.timestamp - a.timestamp) * frac,
      mode: a.mode,
      idx,
    };
  }, [timeline.points, progress]);

  // Fit bounds when a new timeline is loaded
  useEffect(() => {
    if (!map || timeline.points.length < 2) return;
    const bounds = {
      south: timeline.bounds.minLat,
      west: timeline.bounds.minLng,
      north: timeline.bounds.maxLat,
      east: timeline.bounds.maxLng,
    };
    map.fitBounds(bounds, 56);
  }, [map, timeline]);

  // Ghost full-path polyline
  useEffect(() => {
    if (!map) return;
    const line = new google.maps.Polyline({
      map,
      path: timeline.points.map((p) => ({ lat: p.lat, lng: p.lng })),
      strokeColor: '#94a3b8',
      strokeOpacity: 0.32,
      strokeWeight: 3,
      geodesic: true,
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
        strokeOpacity: 0.95,
        strokeWeight: 5,
        geodesic: true,
        zIndex: 5,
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

  // Optional smooth follow camera
  useEffect(() => {
    if (!map || !followCamera || !interpolatedHead) return;
    map.panTo({ lat: interpolatedHead.lat, lng: interpolatedHead.lng });
  }, [map, followCamera, interpolatedHead]);

  const headColor = interpolatedHead ? (colorByMode ? MODE_COLORS[interpolatedHead.mode] : accentColor) : accentColor;

  return (
    <>
      {showVisits &&
        timeline.visits.map((visit) => {
          const reached = !interpolatedHead || visit.startTime <= interpolatedHead.timestamp;
          if (!reached) return null;
          return (
            <AdvancedMarker
              key={visit.id}
              position={{ lat: visit.lat, lng: visit.lng }}
              title={visit.label}
              onClick={() => setSelectedVisit(visit)}
            >
              <Pin background="#0f172a" borderColor={accentColor} glyphColor="#f8fafc" scale={0.78} />
            </AdvancedMarker>
          );
        })}

      {interpolatedHead && (
        <AdvancedMarker
          position={{ lat: interpolatedHead.lat, lng: interpolatedHead.lng }}
          title={`Current position (${MODE_LABELS[interpolatedHead.mode]})`}
          zIndex={20}
        >
          <div className="map-beacon" style={{ '--beacon-color': headColor } as React.CSSProperties}>
            <span className="map-beacon-ring" />
            <span className="map-beacon-core" />
          </div>
        </AdvancedMarker>
      )}

      {selectedVisit && (
        <InfoWindow
          position={{ lat: selectedVisit.lat, lng: selectedVisit.lng }}
          onCloseClick={() => setSelectedVisit(null)}
        >
          <div className="map-infowindow">
            <h3>{selectedVisit.label}</h3>
            {selectedVisit.address && <p>{selectedVisit.address}</p>}
            <p className="map-infowindow-meta">
              {new Date(selectedVisit.startTime).toLocaleString(undefined, {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })}{' '}
              · {selectedVisit.durationMinutes} min
            </p>
          </div>
        </InfoWindow>
      )}
    </>
  );
}

export function InteractiveGoogleMap(props: InteractiveGoogleMapProps) {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
  const mapId = import.meta.env.VITE_GOOGLE_MAPS_MAP_ID || 'DEMO_MAP_ID';
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    const win = window as unknown as { gm_authFailure?: () => void };
    const prev = win.gm_authFailure;
    win.gm_authFailure = () => {
      setAuthError(
        'Google Maps authentication failed. Check VITE_GOOGLE_MAPS_API_KEY referrer restrictions and enabled APIs, or switch to Video Studio mode.'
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
              'Add VITE_GOOGLE_MAPS_API_KEY to your .env file to enable the live interactive Google Map. You can still render and export videos right now in Video Studio mode.'}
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
            colorScheme="DARK"
            gestureHandling="greedy"
            disableDefaultUI={false}
            mapTypeControl={true}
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
              colorByMode={props.colorByMode}
              accentColor={props.accentColor}
            />
          </GoogleMap>
        </div>
      </APIProvider>

      <button
        type="button"
        className={`map-follow-pill ${props.followCamera ? 'is-active' : ''}`}
        onClick={props.onToggleFollow}
        title="Automatically pan the Google Map to follow the active timeline beacon"
      >
        <Crosshair size={14} />
        <span>{props.followCamera ? 'Following Beacon' : 'Follow Beacon'}</span>
      </button>
    </div>
  );
}
