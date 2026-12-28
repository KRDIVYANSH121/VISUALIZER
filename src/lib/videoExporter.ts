import type { ParsedTimeline, VideoExportConfig } from '../types/timeline';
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

export async function exportTimelineVideo(params: {
  timeline: ParsedTimeline;
  config: VideoExportConfig;
  backdropImage: HTMLImageElement | null;
  usingGoogleBackdrop: boolean;
  onProgress: (fraction: number) => void;
  signal: AbortSignal;
}): Promise<ExportResult> {
  const { timeline, config, backdropImage, usingGoogleBackdrop, onProgress, signal } = params;

  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Your browser does not support MediaRecorder video export. Try Chrome, Edge, or Firefox.');
  }

  const offscreen = document.createElement('canvas');
  offscreen.width = config.width;
  offscreen.height = config.height;
  const ctx = offscreen.getContext('2d');
  if (!ctx) throw new Error('Unable to initialize 2D canvas context for video export.');

  const projectedData = buildProjectedPoints(timeline, config);
  const { mimeType, extension } = pickSupportedMimeType();

  // Draw initial frame before starting MediaRecorder so frame 0 is crisp
  renderTimelineFrame(
    ctx,
    { timeline, config, backdropImage, progress: 0, usingGoogleBackdrop },
    projectedData.points,
    projectedData
  );

  const stream = offscreen.captureStream(config.fps);
  const bitrate = config.width >= 1920 ? 8_000_000 : 4_800_000;
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: bitrate,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const stopPromise = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: mimeType }));
    };
    recorder.onerror = (ev) => {
      reject(new Error(`Recording error: ${String((ev as ErrorEvent).message || 'MediaRecorder failed')}`));
    };
  });

  recorder.start(250);

  const durationMs = Math.max(2000, config.durationSeconds * 1000);
  const startWall = performance.now();

  await new Promise<void>((resolve, reject) => {
    const tick = () => {
      if (signal.aborted) {
        recorder.stop();
        stream.getTracks().forEach((t) => t.stop());
        reject(new DOMException('Export cancelled', 'AbortError'));
        return;
      }

      const elapsed = performance.now() - startWall;
      const rawProgress = Math.min(1, elapsed / durationMs);

      // Gentle ease-in-out curve feels more cinematic while keeping end frame crisp
      renderTimelineFrame(
        ctx,
        { timeline, config, backdropImage, progress: rawProgress, usingGoogleBackdrop },
        projectedData.points,
        projectedData
      );
      onProgress(rawProgress);

      if (rawProgress >= 1) {
        // Hold final frame slightly so players show the completed journey
        window.setTimeout(() => {
          if (recorder.state !== 'inactive') recorder.stop();
          stream.getTracks().forEach((t) => t.stop());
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
  return {
    blob,
    url,
    mimeType,
    extension,
    sizeBytes: blob.size,
  };
}

export function exportCanvasSnapshotPng(
  timeline: ParsedTimeline,
  config: VideoExportConfig,
  backdropImage: HTMLImageElement | null,
  usingGoogleBackdrop: boolean,
  progress: number
): void {
  const offscreen = document.createElement('canvas');
  offscreen.width = config.width;
  offscreen.height = config.height;
  const ctx = offscreen.getContext('2d');
  if (!ctx) return;

  const projectedData = buildProjectedPoints(timeline, config);
  renderTimelineFrame(
    ctx,
    { timeline, config, backdropImage, progress, usingGoogleBackdrop },
    projectedData.points,
    projectedData
  );

  const link = document.createElement('a');
  link.download = `visualizer-${config.width}x${config.height}.png`;
  link.href = offscreen.toDataURL('image/png');
  link.click();
}
