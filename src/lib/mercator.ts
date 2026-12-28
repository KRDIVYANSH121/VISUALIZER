import type { TimelineBounds } from '../types/timeline';

const TILE_SIZE = 256;

export function clampLat(lat: number): number {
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
  const worldXMin = lngToWorldX(bounds.minLng);
  const worldXMax = lngToWorldX(bounds.maxLng);
  const worldYMin = latToWorldY(bounds.maxLat);
  const worldYMax = latToWorldY(bounds.minLat);

  const dx = Math.max(Math.abs(worldXMax - worldXMin), 1e-4);
  const dy = Math.max(Math.abs(worldYMax - worldYMin), 1e-4);

  const zoomX = Math.log2((viewportWidth * paddingFactor) / dx);
  const zoomY = Math.log2((viewportHeight * paddingFactor) / dy);
  const rawZoom = Math.min(zoomX, zoomY);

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
  const pxScaleX = canvasWidth / staticWidth;
  const pxScaleY = canvasHeight / staticHeight;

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
