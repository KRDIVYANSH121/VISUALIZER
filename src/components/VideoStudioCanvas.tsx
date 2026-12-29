import React, { useEffect, useMemo, useRef } from 'react';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import type { NetworkGraph, ParsedTimeline, VideoExportConfig } from '../types/timeline';
import { buildProjectedPoints, renderTimelineFrame } from '../lib/videoRenderer';

interface VideoStudioCanvasProps {
  timeline: ParsedTimeline;
  networkGraph?: NetworkGraph;
  config: VideoExportConfig;
  progress: number;
  backdropImage: HTMLImageElement | null;
  backdropStatus: 'idle' | 'loading' | 'google' | 'fallback';
  backdropMessage: string | null;
}

export function VideoStudioCanvas({
  timeline,
  networkGraph,
  config,
  progress,
  backdropImage,
  backdropStatus,
  backdropMessage,
}: VideoStudioCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const projectedData = useMemo(() => buildProjectedPoints(timeline, config), [timeline, config]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    renderTimelineFrame(
      ctx,
      {
        timeline,
        networkGraph,
        config,
        backdropImage,
        progress,
        usingGoogleBackdrop: backdropStatus === 'google' && Boolean(backdropImage),
      },
      projectedData.points,
      projectedData
    );
  }, [timeline, networkGraph, config, progress, backdropImage, backdropStatus, projectedData]);

  const projLabel = (config.viewProjection ?? 'isometric-3d') === 'isometric-3d' ? 'Isometric 3D' : 'Flat 2D';

  return (
    <div className="studio-stage">
      <div className="studio-status-strip">
        <span className="status-chip is-cyan">{projLabel}</span>
        {backdropStatus === 'loading' && (
          <span className="status-chip is-loading">
            <Loader2 size={13} className="spin" /> Loading Google Map backdrop...
          </span>
        )}
        {backdropStatus === 'google' && (
          <span className="status-chip is-google">
            <CheckCircle2 size={13} /> Google Maps Backdrop · Z{projectedData.zoom}
          </span>
        )}
        {backdropStatus === 'fallback' && (
          <span className="status-chip is-fallback">
            <AlertCircle size={13} /> {backdropMessage ?? 'Isometric 3D Vector Backdrop'}
          </span>
        )}
        <span className="status-chip is-neutral">
          {config.width}×{config.height} · {config.fps} fps
        </span>
      </div>

      <div
        className="studio-canvas-frame"
        style={{ aspectRatio: `${config.width} / ${config.height}` } as React.CSSProperties}
      >
        <canvas
          ref={canvasRef}
          width={config.width}
          height={config.height}
          className="studio-canvas"
          aria-label="Animated isometric 3D timeline map video preview canvas"
        />
      </div>
    </div>
  );
}
