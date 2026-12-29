import {
  MODE_COLORS,
  MODE_LABELS,
  type ActivityMode,
  type NetworkGraph,
  type NetworkNode,
  type ParsedTimeline,
  type VideoExportConfig,
} from '../types/timeline';
import {
  fitBoundsZoom,
  mercatorCenterLat,
  projectIsometric,
  projectToCanvas,
  sortByDepth,
  type IsometricConfig,
} from './mercator';
import { buildNetworkGraph } from './networkGraph';
import { THEME } from './theme';

export interface RenderContextData {
  timeline: ParsedTimeline;
  networkGraph?: NetworkGraph;
  config: VideoExportConfig;
  backdropImage: HTMLImageElement | null;
  progress: number; // 0..1
  usingGoogleBackdrop: boolean;
}

export interface ProjectedPoint {
  x: number;
  y: number;
  flatX: number;
  flatY: number;
  depth: number;
  lat: number;
  lng: number;
  timestamp: number;
  speedKmh: number;
  mode: ActivityMode;
  cumulativeDistanceKm: number;
}

export function getMapViewport(timeline: ParsedTimeline, config: VideoExportConfig) {
  const centerLat = mercatorCenterLat(timeline.bounds.minLat, timeline.bounds.maxLat);
  const centerLng = timeline.bounds.centerLng;
  const zoom = fitBoundsZoom(timeline.bounds, config.staticWidth, config.staticHeight, 0.72);
  return { centerLat, centerLng, zoom };
}

export function getIsometricConfig(config: VideoExportConfig): IsometricConfig {
  const uiScale = Math.min(config.width, config.height) / 720;
  return {
    tiltDeg: 52,
    rotationDeg: -26,
    scaleX: 1.04,
    scaleY: 0.62,
    elevationPx: Math.round(78 * uiScale),
  };
}

export function buildProjectedPoints(
  timeline: ParsedTimeline,
  config: VideoExportConfig
): { points: ProjectedPoint[]; centerLat: number; centerLng: number; zoom: number } {
  const { centerLat, centerLng, zoom } = getMapViewport(timeline, config);
  const isIso = (config.viewProjection ?? 'isometric-3d') === 'isometric-3d';
  const isoCfg = getIsometricConfig(config);
  const cx = config.width / 2;
  const cy = config.height / 2 + Math.round(config.height * 0.04);

  const points = timeline.points.map((p) => {
    const flat = projectToCanvas(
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
    if (isIso) {
      const p3 = projectIsometric(flat.x, flat.y, 0, cx, cy, isoCfg);
      return {
        x: p3.x,
        y: p3.y,
        flatX: flat.x,
        flatY: flat.y,
        depth: p3.depth,
        lat: p.lat,
        lng: p.lng,
        timestamp: p.timestamp,
        speedKmh: p.speedKmh,
        mode: p.mode,
        cumulativeDistanceKm: p.cumulativeDistanceKm,
      };
    }
    return {
      x: flat.x,
      y: flat.y,
      flatX: flat.x,
      flatY: flat.y,
      depth: flat.y,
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

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

function formatDistance(km: number, unit: 'km' | 'mi'): string {
  const val = unit === 'mi' ? km * 0.621371 : km;
  return `${val < 10 ? val.toFixed(2) : val.toFixed(1)} ${unit}`;
}

function formatSpeed(kmh: number, unit: 'km' | 'mi'): string {
  const val = unit === 'mi' ? kmh * 0.621371 : kmh;
  return `${Math.round(val)} ${unit === 'mi' ? 'mph' : 'km/h'}`;
}

/** Deterministic PRNG for procedural city facets / isometric blocks */
function seededHash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function drawIsometricCityBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  isoCfg: IsometricConfig,
  isIso: boolean
) {
  // Deep navy → charcoal ambient studio base
  const bg = ctx.createRadialGradient(w * 0.5, h * 0.42, Math.min(w, h) * 0.05, w * 0.5, h * 0.5, Math.max(w, h) * 0.85);
  bg.addColorStop(0, '#101a30');
  bg.addColorStop(0.45, THEME.bg.navy);
  bg.addColorStop(0.78, THEME.bg.charcoal);
  bg.addColorStop(1, THEME.bg.abyss);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Ambient cyan & violet nebula glows for depth
  ctx.save();
  const cyanAura = ctx.createRadialGradient(w * 0.25, h * 0.35, 10, w * 0.25, h * 0.35, w * 0.42);
  cyanAura.addColorStop(0, 'rgba(34, 211, 238, 0.09)');
  cyanAura.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = cyanAura;
  ctx.fillRect(0, 0, w, h);

  const violetAura = ctx.createRadialGradient(w * 0.78, h * 0.62, 10, w * 0.78, h * 0.62, w * 0.44);
  violetAura.addColorStop(0, 'rgba(139, 92, 246, 0.11)');
  violetAura.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = violetAura;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();

  const cx = w / 2;
  const cy = h / 2 + (isIso ? Math.round(h * 0.04) : 0);
  const gridSpan = Math.max(w, h) * 0.76;
  const gridStep = Math.round(Math.min(w, h) / 11);

  const mapPt = (fx: number, fy: number, z = 0) =>
    isIso ? projectIsometric(fx, fy, z, cx, cy, isoCfg) : { x: fx, y: fy, depth: fy };

  // Subtle glowing isometric grid lattice
  ctx.save();
  ctx.lineWidth = 1;
  for (let offset = -gridSpan; offset <= gridSpan; offset += gridStep) {
    const isMajor = Math.abs(Math.round(offset / gridStep)) % 3 === 0;
    ctx.strokeStyle = isMajor ? 'rgba(56, 189, 248, 0.14)' : 'rgba(148, 163, 184, 0.055)';

    const a1 = mapPt(cx + offset, cy - gridSpan, 0);
    const b1 = mapPt(cx + offset, cy + gridSpan, 0);
    ctx.beginPath();
    ctx.moveTo(a1.x, a1.y);
    ctx.lineTo(b1.x, b1.y);
    ctx.stroke();

    const a2 = mapPt(cx - gridSpan, cy + offset, 0);
    const b2 = mapPt(cx + gridSpan, cy + offset, 0);
    ctx.beginPath();
    ctx.moveTo(a2.x, a2.y);
    ctx.lineTo(b2.x, b2.y);
    ctx.stroke();
  }

  // Concentric radar range rings on the ground plane
  const radii = [0.16, 0.3, 0.46, 0.62].map((r) => r * Math.min(w, h));
  for (let rIdx = 0; rIdx < radii.length; rIdx++) {
    const rad = radii[rIdx];
    ctx.strokeStyle = rIdx % 2 === 0 ? 'rgba(34, 211, 238, 0.11)' : 'rgba(139, 92, 246, 0.09)';
    ctx.lineWidth = rIdx === 1 ? 1.4 : 1;
    ctx.beginPath();
    for (let s = 0; s <= 64; s++) {
      const ang = (s / 64) * Math.PI * 2;
      const p = mapPt(cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad, 0);
      if (s === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    ctx.stroke();
  }

  // Procedural low-contrast isometric architectural blocks for tactile 3D spatial depth
  if (isIso) {
    const cell = gridStep * 0.92;
    const half = cell * 0.32;
    const blocks: { gx: number; gy: number; z: number; depth: number; accent: number }[] = [];
    for (let gx = -5; gx <= 5; gx++) {
      for (let gy = -5; gy <= 5; gy++) {
        const distFromCenter = Math.hypot(gx, gy);
        const h1 = seededHash(gx * 31 + gy * 97 + 13);
        if (h1 < 0.62 || distFromCenter < 1.3 || distFromCenter > 5.4) continue;
        const bx = cx + gx * cell;
        const by = cy + gy * cell;
        const z = 0.08 + seededHash(gx * 17 + gy * 53 + 7) * 0.24 * Math.max(0.3, 1 - distFromCenter / 7);
        blocks.push({
          gx: bx,
          gy: by,
          z,
          depth: mapPt(bx, by, 0).depth,
          accent: seededHash(gx * 7 + gy * 19),
        });
      }
    }

    const sortedBlocks = sortByDepth(blocks);
    for (const blk of sortedBlocks) {
      const b1 = mapPt(blk.gx + half, blk.gy - half, 0);
      const b2 = mapPt(blk.gx + half, blk.gy + half, 0);
      const b3 = mapPt(blk.gx - half, blk.gy + half, 0);
      const t0 = mapPt(blk.gx - half, blk.gy - half, blk.z);
      const t1 = mapPt(blk.gx + half, blk.gy - half, blk.z);
      const t2 = mapPt(blk.gx + half, blk.gy + half, blk.z);
      const t3 = mapPt(blk.gx - half, blk.gy + half, blk.z);

      // Left face
      ctx.fillStyle = 'rgba(13, 22, 42, 0.78)';
      ctx.beginPath();
      ctx.moveTo(b3.x, b3.y);
      ctx.lineTo(b2.x, b2.y);
      ctx.lineTo(t2.x, t2.y);
      ctx.lineTo(t3.x, t3.y);
      ctx.closePath();
      ctx.fill();

      // Right face
      ctx.fillStyle = 'rgba(19, 31, 56, 0.8)';
      ctx.beginPath();
      ctx.moveTo(b2.x, b2.y);
      ctx.lineTo(b1.x, b1.y);
      ctx.lineTo(t1.x, t1.y);
      ctx.lineTo(t2.x, t2.y);
      ctx.closePath();
      ctx.fill();

      // Top cap with subtle cyan/violet edge rim
      ctx.fillStyle = 'rgba(26, 40, 68, 0.72)';
      ctx.strokeStyle =
        blk.accent > 0.75
          ? 'rgba(34, 211, 238, 0.28)'
          : blk.accent > 0.5
            ? 'rgba(139, 92, 246, 0.24)'
            : 'rgba(148, 163, 184, 0.14)';
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(t0.x, t0.y);
      ctx.lineTo(t1.x, t1.y);
      ctx.lineTo(t2.x, t2.y);
      ctx.lineTo(t3.x, t3.y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawBatchedNeonSegments(
  ctx: CanvasRenderingContext2D,
  pts: { x: number; y: number; color: string; alpha: number }[],
  lineWidth: number,
  uiScale: number
) {
  if (pts.length < 2) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Group contiguous segments by (color, quantized alpha) for smooth 60fps Canvas performance
  const groups = new Map<string, { color: string; alpha: number; segs: [number, number, number, number][] }>();
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    if (prev.x === curr.x && prev.y === curr.y) continue;
    const qa = Math.max(0.15, Math.round(curr.alpha * 10) / 10);
    const key = `${curr.color}|${qa}`;
    let g = groups.get(key);
    if (!g) {
      g = { color: curr.color, alpha: qa, segs: [] };
      groups.set(key, g);
    }
    g.segs.push([prev.x, prev.y, curr.x, curr.y]);
  }

  // Pass 1: wide additive outer glow
  ctx.globalCompositeOperation = 'lighter';
  for (const g of groups.values()) {
    ctx.strokeStyle = g.color;
    ctx.globalAlpha = g.alpha * 0.24;
    ctx.lineWidth = lineWidth * 3.6 * uiScale;
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of g.segs) {
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();
  }

  // Pass 2: mid neon halo
  for (const g of groups.values()) {
    ctx.strokeStyle = g.color;
    ctx.globalAlpha = g.alpha * 0.55;
    ctx.lineWidth = lineWidth * 1.65 * uiScale;
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of g.segs) {
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();
  }

  // Pass 3: crisp bright core
  ctx.globalCompositeOperation = 'source-over';
  for (const g of groups.values()) {
    ctx.strokeStyle = g.color;
    ctx.globalAlpha = Math.min(1, g.alpha * 0.98);
    ctx.lineWidth = lineWidth * 0.85 * uiScale;
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of g.segs) {
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();
  }

  ctx.restore();
}

function drawSpeedSparkline(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  points: ProjectedPoint[],
  headIdx: number,
  accent: string
) {
  if (points.length < 4) return;
  const maxSpeed = Math.max(10, ...points.map((p) => p.speedKmh));
  ctx.save();
  ctx.beginPath();
  const sampleCount = 36;
  for (let i = 0; i < sampleCount; i++) {
    const idx = Math.round((i / (sampleCount - 1)) * (points.length - 1));
    const sx = x + (i / (sampleCount - 1)) * w;
    const sy = y + h - (Math.min(points[idx].speedKmh, maxSpeed) / maxSpeed) * h;
    if (i === 0) ctx.moveTo(sx, sy);
    else ctx.lineTo(sx, sy);
  }
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const progressRatio = headIdx / Math.max(1, points.length - 1);
  const clipW = Math.max(1, progressRatio * w);
  ctx.beginPath();
  ctx.rect(x, y - 4, clipW, h + 8);
  ctx.clip();

  ctx.beginPath();
  for (let i = 0; i < sampleCount; i++) {
    const idx = Math.round((i / (sampleCount - 1)) * (points.length - 1));
    const sx = x + (i / (sampleCount - 1)) * w;
    const sy = y + h - (Math.min(points[idx].speedKmh, maxSpeed) / maxSpeed) * h;
    if (i === 0) ctx.moveTo(sx, sy);
    else ctx.lineTo(sx, sy);
  }
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

export function renderTimelineFrame(
  ctx: CanvasRenderingContext2D,
  data: RenderContextData,
  projected: ProjectedPoint[],
  viewport: { centerLat: number; centerLng: number; zoom: number }
) {
  const { timeline, config, backdropImage, progress, usingGoogleBackdrop } = data;
  const { width: w, height: h } = config;
  const isLightMap = config.mapStyle === 'google-light' && usingGoogleBackdrop;
  const isIso = (config.viewProjection ?? 'isometric-3d') === 'isometric-3d';
  const showNetworkArcs = config.showNetworkArcs ?? true;
  const showDepthOfField = config.showDepthOfField ?? true;
  const showStopPopups = config.showStopPopups ?? true;
  const uiScale = Math.min(w, h) / 720;
  const isoCfg = getIsometricConfig(config);
  const cx = w / 2;
  const cy = h / 2 + (isIso ? Math.round(h * 0.04) : 0);

  const networkGraph = data.networkGraph ?? buildNetworkGraph(timeline);

  ctx.save();
  ctx.clearRect(0, 0, w, h);

  // 1. Backdrop
  if (backdropImage && usingGoogleBackdrop) {
    if (isIso) {
      // Subtle isometric perspective framing over deep navy base while preserving Google watermark visibly
      drawIsometricCityBackdrop(ctx, w, h, isoCfg, true);
      ctx.save();
      ctx.globalAlpha = 0.88;
      ctx.drawImage(backdropImage, 0, 0, w, h);
      ctx.restore();
    } else {
      ctx.drawImage(backdropImage, 0, 0, w, h);
    }
    const topShade = ctx.createLinearGradient(0, 0, 0, h * 0.28);
    topShade.addColorStop(0, isLightMap ? 'rgba(255,255,255,0.45)' : 'rgba(5,8,17,0.72)');
    topShade.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = topShade;
    ctx.fillRect(0, 0, w, h * 0.28);
  } else {
    drawIsometricCityBackdrop(ctx, w, h, isoCfg, isIso);
  }

  if (projected.length < 2) {
    ctx.restore();
    return;
  }

  // Compute interpolated head along timeline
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
  const headColor = config.colorByMode ? MODE_COLORS[headMode] : config.accentColor;
  const heading = Math.atan2(pB.y - pA.y, pB.x - pA.x);

  // Project network nodes (ground base + elevated pillar tip)
  const projectedNodes = networkGraph.nodes.map((node) => {
    const flat = projectToCanvas(
      node.lat,
      node.lng,
      viewport.centerLat,
      viewport.centerLng,
      viewport.zoom,
      w,
      h,
      config.staticWidth,
      config.staticHeight
    );
    const base = isIso ? projectIsometric(flat.x, flat.y, 0, cx, cy, isoCfg) : { x: flat.x, y: flat.y, depth: flat.y };
    const top = isIso
      ? projectIsometric(flat.x, flat.y, node.elevation, cx, cy, isoCfg)
      : { x: flat.x, y: flat.y - node.elevation * 18 * uiScale, depth: flat.y + 0.001 };
    return { node, base, top, depth: base.depth };
  });
  const nodeMap = new Map(projectedNodes.map((n) => [n.node.id, n]));

  // 2. Ghost preview of full path
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(projected[0].x, projected[0].y);
  for (let i = 1; i < projected.length; i++) {
    ctx.lineTo(projected[i].x, projected[i].y);
  }
  ctx.strokeStyle = isLightMap ? 'rgba(15, 23, 42, 0.16)' : 'rgba(148, 163, 184, 0.2)';
  ctx.lineWidth = Math.max(1.5, config.lineWidth * 0.42 * uiScale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();

  // 3. Interconnected 3D curved Bezier network arcs between data nodes
  if (showNetworkArcs && networkGraph.edges.length > 0) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let eIdx = 0; eIdx < networkGraph.edges.length; eIdx++) {
      const edge = networkGraph.edges[eIdx];
      const from = nodeMap.get(edge.fromId);
      const to = nodeMap.get(edge.toId);
      if (!from || !to) continue;
      if (to.node.startTime > headTime && from.node.startTime > headTime) continue;

      const midX = (from.top.x + to.top.x) / 2;
      const arcLift = (38 + edge.arcHeight * 95) * uiScale * (isIso ? 1 : 0.45);
      const midY = Math.min(from.top.y, to.top.y) - arcLift;

      // Subtle dashed/translucent outer arc
      ctx.beginPath();
      ctx.moveTo(from.top.x, from.top.y);
      ctx.quadraticCurveTo(midX, midY, to.top.x, to.top.y);
      ctx.strokeStyle = edge.color;
      ctx.globalAlpha = edge.kind === 'proximity' ? 0.34 : 0.48;
      ctx.lineWidth = (edge.kind === 'return' ? 2.1 : 1.4) * uiScale;
      ctx.stroke();

      // Animated energy pulse traveling along active arc
      const t = (clampedProgress * (3.2 + (eIdx % 3) * 0.7) + eIdx * 0.23) % 1;
      const oneMinus = 1 - t;
      const px = oneMinus * oneMinus * from.top.x + 2 * oneMinus * t * midX + t * t * to.top.x;
      const py = oneMinus * oneMinus * from.top.y + 2 * oneMinus * t * midY + t * t * to.top.y;
      ctx.globalAlpha = 0.92;
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.arc(px, py, 2.8 * uiScale, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = edge.color;
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.arc(px, py, 7 * uiScale, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // 4. Batched multi-pass glowing neon route trail
  const cometSpan = Math.max(18, Math.round(projected.length * 0.14));
  const startIdx = config.trailStyle === 'comet' ? Math.max(0, headIdx - cometSpan) : 0;
  const trailPts: { x: number; y: number; color: string; alpha: number }[] = [];

  for (let i = startIdx; i <= headIdx + 1; i++) {
    const isLast = i === headIdx + 1;
    const p = isLast ? { ...pB, x: headX, y: headY } : projected[i];
    if (!p) continue;
    let alpha = 1;
    if (config.trailStyle === 'comet') {
      alpha = Math.pow((i - startIdx) / Math.max(1, headIdx + 1 - startIdx), 1.7);
    } else if (config.trailStyle === 'fade') {
      const age = (headIdx + 1 - i) / Math.max(1, projected.length * 0.42);
      alpha = Math.max(0.26, 1 - age * 0.74);
    }
    trailPts.push({
      x: p.x,
      y: p.y,
      color: config.colorByMode ? MODE_COLORS[p.mode] : config.accentColor,
      alpha,
    });
  }
  drawBatchedNeonSegments(ctx, trailPts, config.lineWidth, uiScale);

  // 5. Elevated 3D Glowing Node Pillars (sorted back-to-front)
  let activeNode: { node: NetworkNode; base: { x: number; y: number }; top: { x: number; y: number } } | null = null;
  if (config.showVisits && projectedNodes.length > 0) {
    const sorted = sortByDepth(projectedNodes);
    const labelLimit = 12;
    const totalReached = projectedNodes.filter((n) => n.node.startTime <= headTime).length;

    for (const item of sorted) {
      const { node, base, top } = item;
      const reached = node.startTime <= headTime;
      const isRecent = reached && headTime - node.startTime <= Math.max(timeline.durationMs * 0.16, 10 * 60_000);
      if (isRecent) activeNode = item;

      ctx.save();
      const baseAlpha = reached ? 1 : 0.28;
      ctx.globalAlpha = baseAlpha;

      // Ground halo disc
      ctx.beginPath();
      ctx.ellipse(base.x, base.y, 11 * uiScale, 6 * uiScale, 0, 0, Math.PI * 2);
      ctx.fillStyle = node.accentColor + '33';
      ctx.fill();
      ctx.strokeStyle = node.accentColor;
      ctx.lineWidth = 1.4 * uiScale;
      ctx.stroke();

      // Translucent vertical glass pillar shaft
      const pillarGrad = ctx.createLinearGradient(base.x, base.y, top.x, top.y);
      pillarGrad.addColorStop(0, node.accentColor + '22');
      pillarGrad.addColorStop(1, node.accentColor + 'cc');
      ctx.strokeStyle = pillarGrad;
      ctx.lineWidth = (node.kind === 'hub' ? 4.5 : 3.2) * uiScale;
      ctx.beginPath();
      ctx.moveTo(base.x, base.y);
      ctx.lineTo(top.x, top.y);
      ctx.stroke();

      // Blooming ring on newly reached node
      if (reached) {
        const ageRatio = Math.min(1, (headTime - node.startTime) / Math.max(1, timeline.durationMs * 0.08));
        if (ageRatio < 1) {
          ctx.beginPath();
          ctx.arc(top.x, top.y, (8 + ageRatio * 24) * uiScale, 0, Math.PI * 2);
          ctx.strokeStyle = node.accentColor;
          ctx.globalAlpha = (1 - ageRatio) * 0.78;
          ctx.lineWidth = 2 * uiScale;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }

      // Glowing cap orb
      ctx.shadowColor = node.accentColor;
      ctx.shadowBlur = reached ? 16 * uiScale : 0;
      ctx.beginPath();
      ctx.arc(top.x, top.y, (node.kind === 'hub' ? 7 : 5.5) * uiScale, 0, Math.PI * 2);
      ctx.fillStyle = '#f8fafc';
      ctx.fill();
      ctx.lineWidth = 2.6 * uiScale;
      ctx.strokeStyle = node.accentColor;
      ctx.stroke();

      // Compact node label pills when manageable (active node always gets floating card below)
      if (reached && totalReached <= labelLimit && (!activeNode || activeNode.node.id !== node.id)) {
        ctx.shadowBlur = 0;
        ctx.font = `600 ${Math.round(11 * uiScale)}px ${THEME.fonts.sans}`;
        const label = truncateText(ctx, node.label, 140 * uiScale);
        const tw = ctx.measureText(label).width;
        const px = 8 * uiScale;
        const ph = 20 * uiScale;
        const lx = top.x + 11 * uiScale;
        const ly = top.y - ph / 2;
        ctx.fillStyle = isLightMap ? 'rgba(255,255,255,0.88)' : THEME.bg.glassStrong;
        drawRoundedRect(ctx, lx, ly, tw + px * 2, ph, 6 * uiScale);
        ctx.fill();
        ctx.strokeStyle = node.accentColor + '88';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = isLightMap ? '#0f172a' : THEME.text.primary;
        ctx.textBaseline = 'middle';
        ctx.fillText(label, lx + px, ly + ph / 2 + 0.5);
      }

      ctx.restore();
    }
  }

  // 6. Animated moving beacon with radar pulse & directional chevron
  const pulsePhase = (clampedProgress * 18) % 1;
  ctx.save();
  ctx.beginPath();
  ctx.arc(headX, headY, (12 + pulsePhase * 30) * uiScale, 0, Math.PI * 2);
  ctx.strokeStyle = headColor;
  ctx.globalAlpha = (1 - pulsePhase) * 0.72;
  ctx.lineWidth = 2.5 * uiScale;
  ctx.stroke();

  ctx.globalAlpha = 1;
  ctx.shadowColor = headColor;
  ctx.shadowBlur = 22 * uiScale;
  ctx.beginPath();
  ctx.arc(headX, headY, 9 * uiScale, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = 3.2 * uiScale;
  ctx.strokeStyle = headColor;
  ctx.stroke();

  if (Math.hypot(pB.x - pA.x, pB.y - pA.y) > 0.2) {
    ctx.shadowBlur = 0;
    ctx.translate(headX, headY);
    ctx.rotate(heading);
    ctx.beginPath();
    ctx.moveTo(16 * uiScale, 0);
    ctx.lineTo(8 * uiScale, -5 * uiScale);
    ctx.lineTo(8 * uiScale, 5 * uiScale);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }
  ctx.restore();

  // 7. Depth-of-field tilt-shift atmospheric falloff & vignette (keeps Google bottom margin clear)
  if (showDepthOfField && !isLightMap) {
    ctx.save();
    const horizon = ctx.createLinearGradient(0, 0, 0, h * 0.24);
    horizon.addColorStop(0, 'rgba(5, 8, 17, 0.72)');
    horizon.addColorStop(1, 'rgba(5, 8, 17, 0)');
    ctx.fillStyle = horizon;
    ctx.fillRect(0, 0, w, h * 0.24);

    if (!usingGoogleBackdrop) {
      const vig = ctx.createRadialGradient(headX, headY, Math.min(w, h) * 0.22, w / 2, h / 2, Math.max(w, h) * 0.74);
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, 'rgba(5, 8, 17, 0.56)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();
  }

  // 8. Floating glassmorphic active stop popup card (even when visits.length > 16!)
  if (showStopPopups && activeNode) {
    const popupW = Math.round(230 * uiScale);
    const popupH = Math.round(74 * uiScale);
    let px = activeNode.top.x + 16 * uiScale;
    let py = activeNode.top.y - popupH - 12 * uiScale;
    if (px + popupW > w - 18 * uiScale) px = activeNode.top.x - popupW - 16 * uiScale;
    if (py < 24 * uiScale) py = activeNode.top.y + 18 * uiScale;
    py = Math.min(py, h - popupH - 52 * uiScale);

    ctx.save();
    ctx.fillStyle = isLightMap ? 'rgba(255,255,255,0.92)' : THEME.bg.glassStrong;
    drawRoundedRect(ctx, px, py, popupW, popupH, 12 * uiScale);
    ctx.fill();
    ctx.strokeStyle = activeNode.node.accentColor + 'aa';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Top specular accent line
    ctx.fillStyle = activeNode.node.accentColor;
    ctx.fillRect(px + 12 * uiScale, py, popupW - 24 * uiScale, 2 * uiScale);

    ctx.textBaseline = 'top';
    ctx.font = `700 ${Math.round(9.5 * uiScale)}px ${THEME.fonts.mono}`;
    ctx.fillStyle = activeNode.node.accentColor;
    ctx.fillText(
      `${activeNode.node.kind.toUpperCase()} · ${activeNode.node.degree} LINKS`,
      px + 13 * uiScale,
      py + 11 * uiScale
    );

    ctx.font = `700 ${Math.round(13 * uiScale)}px ${THEME.fonts.sans}`;
    ctx.fillStyle = isLightMap ? '#0f172a' : THEME.text.primary;
    ctx.fillText(truncateText(ctx, activeNode.node.label, popupW - 26 * uiScale), px + 13 * uiScale, py + 27 * uiScale);

    ctx.font = `500 ${Math.round(10.5 * uiScale)}px ${THEME.fonts.mono}`;
    ctx.fillStyle = isLightMap ? '#475569' : THEME.text.muted;
    ctx.fillText(
      `${new Date(activeNode.node.startTime).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} · ${activeNode.node.durationMinutes} min`,
      px + 13 * uiScale,
      py + 49 * uiScale
    );
    ctx.restore();
  }

  // 9. Title Card (Top Left)
  const pad = Math.round(28 * uiScale);
  if (config.showTitleCard && (config.title || config.subtitle)) {
    ctx.save();
    ctx.textBaseline = 'top';
    ctx.font = `700 ${Math.round(30 * uiScale)}px ${THEME.fonts.sans}`;
    ctx.fillStyle = isLightMap ? '#0f172a' : THEME.text.primary;
    if (!isLightMap) {
      ctx.shadowColor = 'rgba(0,0,0,0.72)';
      ctx.shadowBlur = 14 * uiScale;
    }
    ctx.fillText(truncateText(ctx, config.title, w * 0.6), pad, pad + 6 * uiScale);

    if (config.subtitle) {
      ctx.shadowBlur = 0;
      ctx.font = `500 ${Math.round(12.5 * uiScale)}px ${THEME.fonts.mono}`;
      ctx.fillStyle = isLightMap ? 'rgba(15,23,42,0.72)' : THEME.accent.cyanSoft;
      ctx.fillText(truncateText(ctx, config.subtitle, w * 0.6), pad, pad + 44 * uiScale);
    }
    ctx.restore();
  }

  // 10. Floating Glassmorphic Telemetry HUD Card (Bottom Left — safely above Google attribution)
  if (config.showHud) {
    const dt = new Date(headTime);
    const dateStr = dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    const timeStr = dt.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

    const cardW = Math.round(350 * uiScale);
    const cardH = Math.round(108 * uiScale);
    const hudX = pad;
    const hudY = h - cardH - Math.round(44 * uiScale);

    ctx.save();
    ctx.fillStyle = isLightMap ? 'rgba(255,255,255,0.88)' : THEME.bg.glassStrong;
    drawRoundedRect(ctx, hudX, hudY, cardW, cardH, 14 * uiScale);
    ctx.fill();
    ctx.strokeStyle = isLightMap ? 'rgba(15,23,42,0.12)' : THEME.border.glass;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Date & node link counter
    ctx.textBaseline = 'top';
    ctx.font = `600 ${Math.round(11.5 * uiScale)}px ${THEME.fonts.mono}`;
    ctx.fillStyle = isLightMap ? '#334155' : THEME.text.muted;
    ctx.fillText(`${dateStr} · ${timeStr}`, hudX + 16 * uiScale, hudY + 13 * uiScale);

    const badgeText = MODE_LABELS[headMode].toUpperCase();
    ctx.font = `700 ${Math.round(10 * uiScale)}px ${THEME.fonts.sans}`;
    const bw = ctx.measureText(badgeText).width + 16 * uiScale;
    const bx = hudX + cardW - bw - 14 * uiScale;
    const by = hudY + 11 * uiScale;
    ctx.fillStyle = headColor + '2a';
    drawRoundedRect(ctx, bx, by, bw, 20 * uiScale, 10 * uiScale);
    ctx.fill();
    ctx.strokeStyle = headColor + '77';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.fillStyle = isLightMap ? '#0f172a' : headColor;
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeText, bx + 8 * uiScale, by + 10 * uiScale + 0.5);

    // Distance & speed metrics
    ctx.textBaseline = 'top';
    ctx.font = `700 ${Math.round(23 * uiScale)}px ${THEME.fonts.mono}`;
    ctx.fillStyle = isLightMap ? '#0f172a' : THEME.text.primary;
    ctx.fillText(formatDistance(headDist, config.unit), hudX + 16 * uiScale, hudY + 40 * uiScale);

    ctx.font = `600 ${Math.round(12.5 * uiScale)}px ${THEME.fonts.mono}`;
    ctx.fillStyle = headColor;
    ctx.textAlign = 'right';
    ctx.fillText(formatSpeed(headSpeed, config.unit), hudX + cardW - 16 * uiScale, hudY + 47 * uiScale);
    ctx.textAlign = 'left';

    // Speed sparkline along bottom of HUD
    drawSpeedSparkline(
      ctx,
      hudX + 16 * uiScale,
      hudY + 76 * uiScale,
      cardW - 32 * uiScale,
      20 * uiScale,
      projected,
      headIdx,
      headColor
    );

    ctx.restore();
  }

  // 11. Top progress bar
  if (config.showMinimapProgress) {
    const barH = Math.max(4, Math.round(5 * uiScale));
    ctx.save();
    ctx.fillStyle = isLightMap ? 'rgba(15,23,42,0.12)' : 'rgba(255,255,255,0.12)';
    ctx.fillRect(0, 0, w, barH);
    const barGrad = ctx.createLinearGradient(0, 0, w, 0);
    barGrad.addColorStop(0, THEME.accent.cyan);
    barGrad.addColorStop(0.55, THEME.accent.violet);
    barGrad.addColorStop(1, THEME.accent.amber);
    ctx.fillStyle = barGrad;
    ctx.fillRect(0, 0, w * clampedProgress, barH);
    ctx.restore();
  }

  // Clear attribution badge when using offline procedural vector backdrop
  if (!usingGoogleBackdrop) {
    ctx.save();
    ctx.font = `500 ${Math.round(10.5 * uiScale)}px ${THEME.fonts.mono}`;
    ctx.fillStyle = 'rgba(148,163,184,0.72)';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(
      isIso ? 'Isometric 3D Vector Backdrop (Offline)' : 'Flat 2D Vector Backdrop (Offline)',
      w - 16 * uiScale,
      h - 12 * uiScale
    );
    ctx.restore();
  }

  ctx.restore();
}
