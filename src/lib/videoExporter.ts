import type { NetworkGraph, ParsedTimeline, VideoExportConfig } from '../types/timeline';
import { buildProjectedPoints, renderTimelineFrame } from './videoRenderer';

export interface ExportResult {
  blob: Blob;
  url: string;
  mimeType: string;
  extension: string;
  sizeBytes: number;
}

function pickSupportedMimeType(): { mimeType: string; extension: string } {
  const candidates = [
    { mimeType: 'video/mp4;codecs=avc1.42E01E', extension: 'mp4' },
    { mimeType: 'video/mp4', extension: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9', extension: 'webm' },
    { mimeType: 'video/webm;codecs=vp8', extension: 'webm' },
    { mimeType: 'video/webm', extension: 'webm' },
  ];
  for (const c of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(c.mimeType)) {
      return c;
    }
  }
  return { mimeType: 'video/webm', extension: 'webm' };
}

async function waitForFonts(): Promise<void> {
  try {
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]);
    }
  } catch {
    // Graceful fallback if fonts API fails
  }
}

export async function exportTimelineVideo(params: {
  timeline: ParsedTimeline;
  networkGraph?: NetworkGraph;
  config: VideoExportConfig;
  backdropImage: HTMLImageElement | null;
  usingGoogleBackdrop: boolean;
  onProgress: (fraction: number) => void;
  signal: AbortSignal;
}): Promise<ExportResult> {
  const { timeline, networkGraph, config, backdropImage, usingGoogleBackdrop, onProgress, signal } = params;

  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Your browser does not support MediaRecorder video export. Try Chrome, Edge, or Firefox.');
  }

  await waitForFonts();

  const offscreen = document.createElement('canvas');
  offscreen.width = config.width;
  offscreen.height = config.height;
  const ctx = offscreen.getContext('2d');
  if (!ctx) throw new Error('Unable to initialize 2D canvas context for video export.');

  const projectedData = buildProjectedPoints(timeline, config);
  const { mimeType, extension } = pickSupportedMimeType();

  renderTimelineFrame(
    ctx,
    { timeline, networkGraph, config, backdropImage, progress: 0, usingGoogleBackdrop },
    projectedData.points,
    projectedData
  );

  const stream = offscreen.captureStream(config.fps);
  const bitrate = config.width >= 1920 ? 8_500_000 : 5_200_000;
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: bitrate,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const stopPromise = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
    recorder.onerror = (ev) => {
      reject(new Error(`Recording error: ${String((ev as ErrorEvent).message || 'MediaRecorder failed')}`));
    };
  });

  recorder.start(250);

  const clampedDuration = Math.min(60, Math.max(2, Number(config.durationSeconds) || 12));
  const durationMs = clampedDuration * 1000;
  const startWall = performance.now();
  let holdTimer: number | null = null;

  const stopStreamAndRecorder = () => {
    if (holdTimer !== null) {
      window.clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Already stopping
      }
    }
    stream.getTracks().forEach((t) => t.stop());
  };

  await new Promise<void>((resolve, reject) => {
    const tick = () => {
      if (signal.aborted) {
        stopStreamAndRecorder();
        reject(new DOMException('Export cancelled', 'AbortError'));
        return;
      }

      const elapsed = performance.now() - startWall;
      const rawProgress = Math.min(1, elapsed / durationMs);

      renderTimelineFrame(
        ctx,
        { timeline, networkGraph, config, backdropImage, progress: rawProgress, usingGoogleBackdrop },
        projectedData.points,
        projectedData
      );
      onProgress(rawProgress);

      if (rawProgress >= 1) {
        holdTimer = window.setTimeout(() => {
          holdTimer = null;
          stopStreamAndRecorder();
          resolve();
        }, 350);
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  const blob = await stopPromise;
  const url = URL.createObjectURL(blob);
  return { blob, url, mimeType, extension, sizeBytes: blob.size };
}

export async function exportCanvasSnapshotPng(
  timeline: ParsedTimeline,
  config: VideoExportConfig,
  backdropImage: HTMLImageElement | null,
  usingGoogleBackdrop: boolean,
  progress: number,
  networkGraph?: NetworkGraph
): Promise<void> {
  await waitForFonts();
  const offscreen = document.createElement('canvas');
  offscreen.width = config.width;
  offscreen.height = config.height;
  const ctx = offscreen.getContext('2d');
  if (!ctx) return;

  const projectedData = buildProjectedPoints(timeline, config);
  renderTimelineFrame(
    ctx,
    { timeline, networkGraph, config, backdropImage, progress, usingGoogleBackdrop },
    projectedData.points,
    projectedData
  );

  const link = document.createElement('a');
  link.download = `visualizer-${config.width}x${config.height}.png`;
  link.href = offscreen.toDataURL('image/png');
  link.click();
}
