import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MapPin, X } from 'lucide-react';
import type {
  DistanceUnit,
  NetworkGraph,
  NetworkNode,
  ParsedTimeline,
  TimelineVisit,
  TrailStyle,
  VideoExportConfig,
} from '../types/timeline';
import { buildNetworkGraph } from '../lib/networkGraph';
import { buildProjectedPoints, getIsometricConfig, renderTimelineFrame } from '../lib/videoRenderer';
import { projectIsometric, projectToCanvas } from '../lib/mercator';

interface IsometricOfflineCanvasProps {
  timeline: ParsedTimeline;
  networkGraph?: NetworkGraph;
  progress: number;
  distanceUnit: DistanceUnit;
  activeVisitId: string | null;
  autoPopup: boolean;
  trailStyle: TrailStyle;
  showNetworkArcs: boolean;
  showDepthOfField: boolean;
  colorByMode: boolean;
  accentColor: string;
  onSelectVisit: (visit: TimelineVisit | null) => void;
  statusReason?: 'missing-key' | 'auth-failure' | 'offline';
}

export function IsometricOfflineCanvas(props: IsometricOfflineCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ width: 960, height: 600 });
  const [hoveredNode, setHoveredNode] = useState<{ node: NetworkNode; x: number; y: number } | null>(null);

  const graph = useMemo(
    () => props.networkGraph ?? buildNetworkGraph(props.timeline),
    [props.networkGraph, props.timeline]
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 50 && rect.height > 50) {
        setSize({ width: Math.round(rect.width), height: Math.round(rect.height) });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const config: VideoExportConfig = useMemo(
    () => ({
      aspectPreset: 'landscape-720',
      width: size.width,
      height: size.height,
      staticWidth: Math.min(640, size.width),
      staticHeight: Math.min(640, size.height),
      durationSeconds: 18,
      fps: 30,
      mapStyle: 'vector-grid',
      trailStyle: props.trailStyle,
      lineWidth: 4,
      showVisits: true,
      showHud: false,
      showTitleCard: false,
      showMinimapProgress: true,
      colorByMode: props.colorByMode,
      accentColor: props.accentColor,
      unit: props.distanceUnit,
      title: '',
      subtitle: '',
      viewProjection: 'isometric-3d',
      showNetworkArcs: props.showNetworkArcs,
      showDepthOfField: props.showDepthOfField,
      showStopPopups: false,
    }),
    [size, props.trailStyle, props.colorByMode, props.accentColor, props.distanceUnit, props.showNetworkArcs, props.showDepthOfField]
  );

  const projectedData = useMemo(() => buildProjectedPoints(props.timeline, config), [props.timeline, config]);

  const screenNodes = useMemo(() => {
    const isoCfg = getIsometricConfig(config);
    const cx = config.width / 2;
    const cy = config.height / 2 + Math.round(config.height * 0.04);
    return graph.nodes.map((node) => {
      const flat = projectToCanvas(
        node.lat,
        node.lng,
        projectedData.centerLat,
        projectedData.centerLng,
        projectedData.zoom,
        config.width,
        config.height,
        config.staticWidth,
        config.staticHeight
      );
      const top = projectIsometric(flat.x, flat.y, node.elevation, cx, cy, isoCfg);
      return { node, x: top.x, y: top.y };
    });
  }, [graph.nodes, config, projectedData]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(size.width * dpr);
    canvas.height = Math.round(size.height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderTimelineFrame(
      ctx,
      {
        timeline: props.timeline,
        networkGraph: graph,
        config,
        backdropImage: null,
        progress: props.progress,
        usingGoogleBackdrop: false,
      },
      projectedData.points,
      projectedData
    );
  }, [size, props.timeline, graph, config, props.progress, projectedData]);

  const selectedNode = useMemo(() => {
    if (props.activeVisitId) return screenNodes.find((n) => n.node.id === props.activeVisitId) ?? null;
    if (hoveredNode) return screenNodes.find((n) => n.node.id === hoveredNode.node.id) ?? hoveredNode;
    if (!props.autoPopup) return null;
    const headTime = props.timeline.startTime + (props.timeline.endTime - props.timeline.startTime) * props.progress;
    const windowMs = Math.max(props.timeline.durationMs * 0.16, 10 * 60_000);
    let best: { node: NetworkNode; x: number; y: number } | null = null;
    for (const sn of screenNodes) {
      if (sn.node.startTime <= headTime && headTime - sn.node.startTime <= windowMs) best = sn;
    }
    return best;
  }, [props.activeVisitId, props.autoPopup, props.timeline, props.progress, hoveredNode, screenNodes]);

  const findNearestNode = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    let best: { node: NetworkNode; x: number; y: number } | null = null;
    let bestDist = 28;
    for (const sn of screenNodes) {
      const d = Math.hypot(sn.x - mx, sn.y - my);
      if (d < bestDist) {
        bestDist = d;
        best = sn;
      }
    }
    return best;
  };

  const statusText =
    props.statusReason === 'auth-failure'
      ? 'Google Maps key rejected — showing Interactive Isometric 3D View'
      : props.statusReason === 'missing-key'
        ? 'No Google Maps key set — showing Interactive Isometric 3D View'
        : 'Interactive Isometric 3D Vector View';

  return (
    <div className="iso-offline-shell" ref={containerRef}>
      <canvas
        ref={canvasRef}
        className="iso-offline-canvas"
        style={{ width: size.width, height: size.height }}
        onMouseMove={(e) => setHoveredNode(findNearestNode(e))}
        onMouseLeave={() => setHoveredNode(null)}
        onClick={(e) => {
          const hit = findNearestNode(e);
          if (!hit) {
            props.onSelectVisit(null);
            return;
          }
          const visit = props.timeline.visits.find((v) => v.id === hit.node.id) ?? null;
          props.onSelectVisit(visit);
        }}
        aria-label="Interactive isometric 3D network map canvas"
      />

      <div className="iso-offline-badge">{statusText}</div>

      {selectedNode && (
        <div
          className="glass-popup-card"
          style={{
            left: Math.min(Math.max(16, selectedNode.x + 14), Math.max(16, size.width - 260)),
            top: Math.min(Math.max(52, selectedNode.y - 120), Math.max(52, size.height - 165)),
            borderColor: selectedNode.node.accentColor + '99',
          }}
        >
          <div className="glass-popup-head">
            <span className="glass-popup-kind" style={{ color: selectedNode.node.accentColor }}>
              <MapPin size={11} /> {selectedNode.node.kind.toUpperCase()} · #{selectedNode.node.index + 1}
            </span>
            <button
              type="button"
              className="glass-popup-close"
              onClick={() => props.onSelectVisit(null)}
              aria-label="Close location popup"
            >
              <X size={13} />
            </button>
          </div>
          <h3>{selectedNode.node.label}</h3>
          {selectedNode.node.address && <p className="glass-popup-addr">{selectedNode.node.address}</p>}
          <p className="glass-popup-meta">
            {new Date(selectedNode.node.startTime).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} ·{' '}
            {selectedNode.node.durationMinutes} min · {selectedNode.node.degree} links
          </p>
          <p className="glass-popup-coords">
            {selectedNode.node.lat.toFixed(4)}, {selectedNode.node.lng.toFixed(4)}
          </p>
        </div>
      )}
    </div>
  );
}
