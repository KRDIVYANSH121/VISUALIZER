import type { TimelineBounds } from '../types/timeline';

const TILE_SIZE = 256;

export function clampLat(lat: number): number {
  if (Number.isNaN(lat)) return 0;
  return Math.max(-85.05112878, Math.min(85.05112878, lat));
}

export function latToWorldY(lat: number): number {
  const sin = Math.sin((clampLat(lat) * Math.PI) / 180);
  const y = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
  return y * TILE_SIZE;
}

export function lngToWorldX(lng: number): number {
  return ((lng + 180) / 360) * TILE_SIZE;
}

/**
 * Computes the highest integer zoom (matching Google Static Maps API) that fits `bounds`
 * inside a `viewportWidth x viewportHeight` CSS-pixel frame with comfortable padding.
 */
export function fitBoundsZoom(
  bounds: TimelineBounds,
  viewportWidth: number,
  viewportHeight: number,
  paddingFactor = 0.72
): number {
  if (
    !Number.isFinite(viewportWidth) ||
    viewportWidth <= 0 ||
    !Number.isFinite(viewportHeight) ||
    viewportHeight <= 0 ||
    !Number.isFinite(paddingFactor) ||
    paddingFactor <= 0
  ) {
    return 2;
  }

  const worldXMin = lngToWorldX(bounds.minLng);
  let worldXMax = lngToWorldX(bounds.maxLng);
  if (worldXMax < worldXMin || bounds.minLng > bounds.maxLng) {
    worldXMax += TILE_SIZE;
  }
  const worldYMin = latToWorldY(bounds.maxLat);
  const worldYMax = latToWorldY(bounds.minLat);

  const dx = Math.max(Math.abs(worldXMax - worldXMin), 1e-4);
  const dy = Math.max(Math.abs(worldYMax - worldYMin), 1e-4);

  const zoomX = Math.log2((viewportWidth * paddingFactor) / dx);
  const zoomY = Math.log2((viewportHeight * paddingFactor) / dy);
  const rawZoom = Math.min(zoomX, zoomY);
  if (!Number.isFinite(rawZoom)) {
    return 2;
  }

  return Math.max(2, Math.min(18, Math.floor(rawZoom)));
}

/**
 * Projects (lat, lng) onto pixel coordinates of a canvas whose geographic projection
 * matches Google Maps Static API centered at `(centerLat, centerLng)` at integer `zoom`.
 */
export function projectToCanvas(
  lat: number,
  lng: number,
  centerLat: number,
  centerLng: number,
  zoom: number,
  canvasWidth: number,
  canvasHeight: number,
  staticWidth: number,
  staticHeight: number
): { x: number; y: number } {
  const worldScale = Math.pow(2, zoom);
  const pxScaleX = Number.isFinite(staticWidth) && staticWidth > 0 ? canvasWidth / staticWidth : 1;
  const pxScaleY = Number.isFinite(staticHeight) && staticHeight > 0 ? canvasHeight / staticHeight : 1;

  const cx = lngToWorldX(centerLng) * worldScale;
  const cy = latToWorldY(centerLat) * worldScale;
  const px = lngToWorldX(lng) * worldScale;
  const py = latToWorldY(lat) * worldScale;

  // Handle antimeridian wrap gently
  const halfWorld = (TILE_SIZE * worldScale) / 2;
  let dx = px - cx;
  if (dx > halfWorld) dx -= halfWorld * 2;
  if (dx < -halfWorld) dx += halfWorld * 2;

  return {
    x: canvasWidth / 2 + dx * pxScaleX,
    y: canvasHeight / 2 + (py - cy) * pxScaleY,
  };
}

/**
 * Exact center latitude in Web Mercator midpoint so top/bottom route margins are visually balanced.
 */
export function mercatorCenterLat(minLat: number, maxLat: number): number {
  const y1 = latToWorldY(maxLat);
  const y2 = latToWorldY(minLat);
  const midY = (y1 + y2) / 2 / TILE_SIZE;
  const n = Math.PI - 2 * Math.PI * midY;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

export interface IsometricConfig {
  tiltDeg?: number;      // default 52
  rotationDeg?: number;  // default -28
  scaleX?: number;       // default 1
  scaleY?: number;       // default 0.56
  elevationPx?: number;  // max Z pillar height in px
}

export interface Point3D {
  x: number;
  y: number;
  depth: number;
}

const DEFAULT_TILT_DEG = 52;
const DEFAULT_ROTATION_DEG = -28;
const DEFAULT_SCALE_X = 1;
const DEFAULT_SCALE_Y = 0.56;
const DEFAULT_ELEVATION_PX = 64;

/**
 * Projects a flat 2D point with normalized elevation `z` (0..1+) into isometric 3D screen space.
 * Higher `z` lifts upward (smaller screen `y`), and `depth` increases toward the viewer for back-to-front sorting.
 */
export function projectIsometric(
  flatX: number,
  flatY: number,
  z: number,
  centerX: number,
  centerY: number,
  config?: IsometricConfig
): Point3D {
  const tiltDeg = Number.isFinite(config?.tiltDeg) ? (config!.tiltDeg as number) : DEFAULT_TILT_DEG;
  const rotationDeg = Number.isFinite(config?.rotationDeg) ? (config!.rotationDeg as number) : DEFAULT_ROTATION_DEG;
  const scaleX = Number.isFinite(config?.scaleX) ? (config!.scaleX as number) : DEFAULT_SCALE_X;
  const scaleY = Number.isFinite(config?.scaleY) ? (config!.scaleY as number) : DEFAULT_SCALE_Y;
  const elevationPx = Number.isFinite(config?.elevationPx) ? (config!.elevationPx as number) : DEFAULT_ELEVATION_PX;

  const safeCenterX = Number.isFinite(centerX) ? centerX : 0;
  const safeCenterY = Number.isFinite(centerY) ? centerY : 0;
  const dx = Number.isFinite(flatX - safeCenterX) ? flatX - safeCenterX : 0;
  const dy = Number.isFinite(flatY - safeCenterY) ? flatY - safeCenterY : 0;
  const safeZ = Number.isFinite(z) ? z : 0;

  const rotRad = (rotationDeg * Math.PI) / 180;
  const tiltRad = (Math.max(0, Math.min(85, tiltDeg)) * Math.PI) / 180;
  const cosR = Math.cos(rotRad);
  const sinR = Math.sin(rotRad);

  const rx = dx * cosR - dy * sinR;
  const ry = dx * sinR + dy * cosR;

  const tiltCos = Math.max(0.15, Math.cos(tiltRad));
  const hasExplicitTilt = config?.tiltDeg !== undefined && Number.isFinite(config.tiltDeg);
  const effectiveScaleY = hasExplicitTilt
    ? config?.scaleY !== undefined && Number.isFinite(config.scaleY)
      ? scaleY * tiltCos
      : tiltCos
    : scaleY;

  return {
    x: safeCenterX + rx * scaleX,
    y: safeCenterY + ry * effectiveScaleY - safeZ * elevationPx,
    depth: ry + safeZ * 0.001,
  };
}

/**
 * Returns a new array sorted in ascending depth order (back-to-front painter's algorithm).
 */
export function sortByDepth<T extends { depth: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const da = a.depth;
    const db = b.depth;
    const aNaN = Number.isNaN(da);
    const bNaN = Number.isNaN(db);
    if (aNaN && bNaN) return 0;
    if (aNaN) return 1;
    if (bNaN) return -1;
    if (da === db) return 0;
    return da < db ? -1 : 1;
  });
}

