import {
  MODE_COLORS,
  MODE_LABELS,
  type ParsedTimeline,
  type VideoExportConfig,
} from '../types/timeline';
import { fitBoundsZoom, mercatorCenterLat, projectToCanvas } from './mercator';

export interface RenderContextData {
  timeline: ParsedTimeline;
  config: VideoExportConfig;
  backdropImage: HTMLImageElement | null;
  progress: number; // 0..1
  usingGoogleBackdrop: boolean;
}

export interface ProjectedPoint {
  x: number;
  y: number;
  lat: number;
  lng: number;
  timestamp: number;
  speedKmh: number;
  mode: ParsedTimeline['points'][number]['mode'];
  cumulativeDistanceKm: number;
}

export function getMapViewport(timeline: ParsedTimeline, config: VideoExportConfig) {
  const centerLat = mercatorCenterLat(timeline.bounds.minLat, timeline.bounds.maxLat);
  const centerLng = timeline.bounds.centerLng;
  const zoom = fitBoundsZoom(timeline.bounds, config.staticWidth, config.staticHeight, 0.72);
  return { centerLat, centerLng, zoom };
}

export function buildProjectedPoints(
  timeline: ParsedTimeline,
  config: VideoExportConfig
): { points: ProjectedPoint[]; centerLat: number; centerLng: number; zoom: number } {
  const { centerLat, centerLng, zoom } = getMapViewport(timeline, config);
  const points = timeline.points.map((p) => {
    const { x, y } = projectToCanvas(
      p.lat,
      p.lng,
      centerLat,
      centerLng,
      zoom,
      config.width,
      config.height,
      config.staticWidth,
      config.staticHeight
    );
    return {
      x,
      y,
      lat: p.lat,
      lng: p.lng,
      timestamp: p.timestamp,
      speedKmh: p.speedKmh,
      mode: p.mode,
      cumulativeDistanceKm: p.cumulativeDistanceKm,
    };
  });
  return { points, centerLat, centerLng, zoom };
}

function drawVectorGridBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const grad = ctx.createRadialGradient(w * 0.5, h * 0.45, Math.min(w, h) * 0.08, w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
  grad.addColorStop(0, '#131d2e');
  grad.addColorStop(0.55, '#0b1220');
  grad.addColorStop(1, '#060a12');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle topographic grid lines
  const step = Math.round(Math.min(w, h) / 14);
  ctx.save();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.07)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= w; x += step) {
    ctx.beginPath();
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, h);
    ctx.stroke();
  }
  for (let y = 0; y <= h; y += step) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(w, y + 0.5);
    ctx.stroke();
  }

  // Subtle radar rings around center
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.06)';
  for (let r = 1; r <= 4; r++) {
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, r * Math.min(w, h) * 0.14, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function formatDistance(km: number, unit: 'km' | 'mi'): string {
  const val = unit === 'mi' ? km * 0.621371 : km;
  return `${val < 10 ? val.toFixed(2) : val.toFixed(1)} ${unit}`;
}

function formatSpeed(kmh: number, unit: 'km' | 'mi'): string {
  const val = unit === 'mi' ? kmh * 0.621371 : kmh;
  return `${Math.round(val)} ${unit === 'mi' ? 'mph' : 'km/h'}`;
}

export function renderTimelineFrame(
  ctx: CanvasRenderingContext2D,
  data: RenderContextData,
  projected: ProjectedPoint[],
  viewport: { centerLat: number; centerLng: number; zoom: number }
) {
  const { timeline, config, backdropImage, progress, usingGoogleBackdrop } = data;
  const { width: w, height: h } = config;
  const isLightMap = config.mapStyle === 'google-light';
  const uiScale = Math.min(w, h) / 720;

  ctx.save();
  ctx.clearRect(0, 0, w, h);

  // 1. Backdrop (real Google Maps Static API PNG or Studio Vector Grid)
  if (backdropImage && usingGoogleBackdrop) {
    ctx.drawImage(backdropImage, 0, 0, w, h);
    // Very subtle vignette ONLY along the top/left edges so we never obscure the Google watermark at bottom
    const topShade = ctx.createLinearGradient(0, 0, 0, h * 0.28);
    topShade.addColorStop(0, isLightMap ? 'rgba(255,255,255,0.42)' : 'rgba(6,10,18,0.62)');
    topShade.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = topShade;
    ctx.fillRect(0, 0, w, h * 0.28);
  } else {
    drawVectorGridBackdrop(ctx, w, h);
  }

  if (projected.length < 2) {
    ctx.restore();
    return;
  }

  // 2. Faint preview ghost of full path
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(projected[0].x, projected[0].y);
  for (let i = 1; i < projected.length; i++) {
    ctx.lineTo(projected[i].x, projected[i].y);
  }
  ctx.strokeStyle = isLightMap ? 'rgba(15, 23, 42, 0.14)' : 'rgba(148, 163, 184, 0.18)';
  ctx.lineWidth = Math.max(1.5, config.lineWidth * 0.45 * uiScale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();

  // 3. Interpolated head index from progress (0..1)
  const clampedProgress = Math.max(0, Math.min(1, progress));
  const floatIdx = clampedProgress * (projected.length - 1);
  const headIdx = Math.floor(floatIdx);
  const frac = floatIdx - headIdx;
  const pA = projected[headIdx];
  const pB = projected[Math.min(headIdx + 1, projected.length - 1)];

  const headX = pA.x + (pB.x - pA.x) * frac;
  const headY = pA.y + (pB.y - pA.y) * frac;
  const headTime = pA.timestamp + (pB.timestamp - pA.timestamp) * frac;
  const headDist = pA.cumulativeDistanceKm + (pB.cumulativeDistanceKm - pA.cumulativeDistanceKm) * frac;
  const headSpeed = pA.speedKmh + (pB.speedKmh - pA.speedKmh) * frac;
  const headMode = pA.mode;
  const heading = Math.atan2(pB.y - pA.y, pB.x - pA.x);

  // 4. Determine trail window
  const cometSpan = Math.max(18, Math.round(projected.length * 0.14));
  const startIdx = config.trailStyle === 'comet' ? Math.max(0, headIdx - cometSpan) : 0;

  // 5. Draw active route trail with glow
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (let i = startIdx + 1; i <= headIdx + 1; i++) {
    const isLastSeg = i === headIdx + 1;
    const prev = projected[i - 1];
    const curr = isLastSeg ? { ...pB, x: headX, y: headY } : projected[i];
    if (!prev || !curr) continue;
    if (prev.x === curr.x && prev.y === curr.y) continue;

    let alpha = 1;
    if (config.trailStyle === 'comet') {
      const localPos = (i - startIdx) / Math.max(1, headIdx + 1 - startIdx);
      alpha = Math.pow(localPos, 1.8);
    } else if (config.trailStyle === 'fade') {
      const age = (headIdx + 1 - i) / Math.max(1, projected.length * 0.4);
      alpha = Math.max(0.28, 1 - age * 0.72);
    }

    const strokeColor = config.colorByMode ? MODE_COLORS[curr.mode] : config.accentColor;

    // Soft outer glow
    ctx.globalAlpha = alpha * 0.34;
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = config.lineWidth * 2.8 * uiScale;
    ctx.beginPath();
    ctx.moveTo(prev.x, prev.y);
    ctx.lineTo(curr.x, curr.y);
    ctx.stroke();

    // Crisp bright core
    ctx.globalAlpha = alpha * 0.96;
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = config.lineWidth * uiScale;
    ctx.beginPath();
    ctx.moveTo(prev.x, prev.y);
    ctx.lineTo(curr.x, curr.y);
    ctx.stroke();
  }
  ctx.restore();

  // 6. Draw visit / checkpoint rings
  if (config.showVisits && timeline.visits.length > 0) {
    ctx.save();
    for (const visit of timeline.visits) {
      if (visit.startTime > headTime) continue;
      const vp = projectToCanvas(
        visit.lat,
        visit.lng,
        viewport.centerLat,
        viewport.centerLng,
        viewport.zoom,
        w,
        h,
        config.staticWidth,
        config.staticHeight
      );
      const ageRatio = Math.min(1, (headTime - visit.startTime) / Math.max(1, timeline.durationMs * 0.08));
      const baseR = 6.5 * uiScale;

      // Bloom ring when newly reached
      if (ageRatio < 1) {
        ctx.beginPath();
        ctx.arc(vp.x, vp.y, baseR + ageRatio * 22 * uiScale, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(56, 189, 248, ${(1 - ageRatio) * 0.75})`;
        ctx.lineWidth = 2 * uiScale;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(vp.x, vp.y, baseR, 0, Math.PI * 2);
      ctx.fillStyle = isLightMap ? '#0f172a' : '#f8fafc';
      ctx.fill();
      ctx.lineWidth = 2.5 * uiScale;
      ctx.strokeStyle = config.accentColor;
      ctx.stroke();

      // Label pill (keep uncluttered when many stops exist)
      if (timeline.visits.length <= 16) {
        ctx.font = `600 ${Math.round(12 * uiScale)}px "Space Grotesk", system-ui, sans-serif`;
        const textW = ctx.measureText(visit.label).width;
        const px = 8 * uiScale;
        const pillH = 22 * uiScale;
        const lx = vp.x + 12 * uiScale;
        const ly = vp.y - pillH / 2;

        ctx.fillStyle = isLightMap ? 'rgba(255,255,255,0.9)' : 'rgba(10,15,26,0.82)';
        drawRoundedRect(ctx, lx, ly, textW + px * 2, pillH, 6 * uiScale);
        ctx.fill();
        ctx.strokeStyle = isLightMap ? 'rgba(15,23,42,0.12)' : 'rgba(148,163,184,0.28)';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = isLightMap ? '#0f172a' : '#e2e8f0';
        ctx.textBaseline = 'middle';
        ctx.fillText(visit.label, lx + px, ly + pillH / 2 + 0.5);
      }
    }
    ctx.restore();
  }

  // 7. Animated moving beacon (radar pulse + heading chevron)
  const pulsePhase = (progress * 18) % 1;
  const headColor = config.colorByMode ? MODE_COLORS[headMode] : config.accentColor;
  ctx.save();
  ctx.beginPath();
  ctx.arc(headX, headY, (12 + pulsePhase * 28) * uiScale, 0, Math.PI * 2);
  ctx.strokeStyle = headColor;
  ctx.globalAlpha = (1 - pulsePhase) * 0.65;
  ctx.lineWidth = 2.5 * uiScale;
  ctx.stroke();

  ctx.globalAlpha = 1;
  ctx.shadowColor = headColor;
  ctx.shadowBlur = 18 * uiScale;
  ctx.beginPath();
  ctx.arc(headX, headY, 8.5 * uiScale, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = 3 * uiScale;
  ctx.strokeStyle = headColor;
  ctx.stroke();

  // Subtle directional arrow
  if (Math.hypot(pB.x - pA.x, pB.y - pA.y) > 0.25) {
    ctx.shadowBlur = 0;
    ctx.translate(headX, headY);
    ctx.rotate(heading);
    ctx.beginPath();
    ctx.moveTo(15 * uiScale, 0);
    ctx.lineTo(8 * uiScale, -5 * uiScale);
    ctx.lineTo(8 * uiScale, 5 * uiScale);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }
  ctx.restore();

  // 8. Title Card (Top Left)
  const pad = Math.round(28 * uiScale);
  if (config.showTitleCard && (config.title || config.subtitle)) {
    ctx.save();
    ctx.textBaseline = 'top';
    ctx.font = `700 ${Math.round(30 * uiScale)}px "Space Grotesk", system-ui, sans-serif`;
    ctx.fillStyle = isLightMap ? '#0f172a' : '#f8fafc';
    if (!isLightMap) {
      ctx.shadowColor = 'rgba(0,0,0,0.65)';
      ctx.shadowBlur = 12 * uiScale;
    }
    ctx.fillText(config.title, pad, pad);

    if (config.subtitle) {
      ctx.font = `500 ${Math.round(14 * uiScale)}px "JetBrains Mono", monospace`;
      ctx.fillStyle = isLightMap ? 'rgba(15,23,42,0.72)' : 'rgba(203,213,225,0.84)';
      ctx.fillText(config.subtitle, pad, pad + 38 * uiScale);
    }
    ctx.restore();
  }

  // 9. Live HUD Telemetry Card (Bottom Left — safely positioned above bottom Google attribution edge)
  if (config.showHud) {
    const dt = new Date(headTime);
    const dateStr = dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    const timeStr = dt.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

    const cardW = Math.round(320 * uiScale);
    const cardH = Math.round(92 * uiScale);
    const cx = pad;
    const cy = h - cardH - Math.round(42 * uiScale);

    ctx.save();
    ctx.fillStyle = isLightMap ? 'rgba(255,255,255,0.86)' : 'rgba(10,15,26,0.82)';
    drawRoundedRect(ctx, cx, cy, cardW, cardH, 14 * uiScale);
    ctx.fill();
    ctx.strokeStyle = isLightMap ? 'rgba(15,23,42,0.12)' : 'rgba(148,163,184,0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Timestamp line
    ctx.font = `600 ${Math.round(13 * uiScale)}px "JetBrains Mono", monospace`;
    ctx.fillStyle = isLightMap ? '#334155' : '#94a3b8';
    ctx.textBaseline = 'top';
    ctx.fillText(`${dateStr}  ·  ${timeStr}`, cx + 16 * uiScale, cy + 14 * uiScale);

    // Mode pill on right
    const badgeText = MODE_LABELS[headMode].toUpperCase();
    ctx.font = `700 ${Math.round(10 * uiScale)}px "Space Grotesk", system-ui, sans-serif`;
    const bw = ctx.measureText(badgeText).width + 16 * uiScale;
    const bx = cx + cardW - bw - 14 * uiScale;
    const by = cy + 12 * uiScale;
    ctx.fillStyle = headColor + '33';
    drawRoundedRect(ctx, bx, by, bw, 20 * uiScale, 10 * uiScale);
    ctx.fill();
    ctx.fillStyle = isLightMap ? '#0f172a' : headColor;
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeText, bx + 8 * uiScale, by + 10 * uiScale + 0.5);

    // Primary metrics
    ctx.textBaseline = 'top';
    ctx.font = `700 ${Math.round(24 * uiScale)}px "JetBrains Mono", monospace`;
    ctx.fillStyle = isLightMap ? '#0f172a' : '#f8fafc';
    ctx.fillText(formatDistance(headDist, config.unit), cx + 16 * uiScale, cy + 44 * uiScale);

    ctx.font = `600 ${Math.round(14 * uiScale)}px "JetBrains Mono", monospace`;
    ctx.fillStyle = headColor;
    ctx.textAlign = 'right';
    ctx.fillText(formatSpeed(headSpeed, config.unit), cx + cardW - 16 * uiScale, cy + 52 * uiScale);
    ctx.textAlign = 'left';

    ctx.restore();
  }

  // 10. Slim progress bar along bottom-left/top edge (away from Google logo bottom-right/left)
  if (config.showMinimapProgress) {
    const barH = Math.max(4, Math.round(5 * uiScale));
    ctx.save();
    ctx.fillStyle = isLightMap ? 'rgba(15,23,42,0.12)' : 'rgba(255,255,255,0.14)';
    ctx.fillRect(0, 0, w, barH);
    ctx.fillStyle = headColor;
    ctx.fillRect(0, 0, w * clampedProgress, barH);
    ctx.restore();
  }

  // Clear attribution badge when using offline Studio Vector Grid
  if (!usingGoogleBackdrop) {
    ctx.save();
    ctx.font = `500 ${Math.round(11 * uiScale)}px "JetBrains Mono", monospace`;
    ctx.fillStyle = 'rgba(148,163,184,0.65)';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText('Minimal Vector Grid (Offline Mode)', w - 16 * uiScale, h - 12 * uiScale);
    ctx.restore();
  }

  ctx.restore();
}
