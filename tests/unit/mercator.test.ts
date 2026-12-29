import { describe, expect, test } from 'bun:test';
import {
  clampLat,
  fitBoundsZoom,
  latToWorldY,
  lngToWorldX,
  mercatorCenterLat,
  projectIsometric,
  projectToCanvas,
  sortByDepth,
} from '../../src/lib/mercator';

describe('mercator 2D projections', () => {
  test('clampLat stays within Web Mercator bounds', () => {
    expect(clampLat(90)).toBeCloseTo(85.05112878, 6);
    expect(clampLat(-90)).toBeCloseTo(-85.05112878, 6);
    expect(clampLat(Infinity)).toBeCloseTo(85.05112878, 6);
    expect(clampLat(-Infinity)).toBeCloseTo(-85.05112878, 6);
    expect(clampLat(NaN)).toBe(0);
    expect(clampLat(28.6139)).toBeCloseTo(28.6139, 6);
  });

  test('lngToWorldX and latToWorldY map key coordinates accurately', () => {
    expect(lngToWorldX(-180)).toBeCloseTo(0, 6);
    expect(lngToWorldX(0)).toBeCloseTo(128, 6);
    expect(lngToWorldX(180)).toBeCloseTo(256, 6);
    expect(latToWorldY(0)).toBeCloseTo(128, 6);
    expect(latToWorldY(45)).toBeLessThan(latToWorldY(0));
    expect(latToWorldY(-45)).toBeGreaterThan(latToWorldY(0));
  });

  test('fitBoundsZoom handles normal and degenerate bounds within [2, 18]', () => {
    const cityZoom = fitBoundsZoom(
      {
        minLat: 28.55,
        maxLat: 28.68,
        minLng: 77.14,
        maxLng: 77.28,
        centerLat: 28.615,
        centerLng: 77.21,
      },
      640,
      360
    );
    expect(cityZoom).toBeGreaterThanOrEqual(9);
    expect(cityZoom).toBeLessThanOrEqual(13);

    const pointZoom = fitBoundsZoom(
      {
        minLat: 28.6139,
        maxLat: 28.6139,
        minLng: 77.209,
        maxLng: 77.209,
        centerLat: 28.6139,
        centerLng: 77.209,
      },
      640,
      360
    );
    expect(pointZoom).toBe(18);

    const globalZoom = fitBoundsZoom(
      {
        minLat: -80,
        maxLat: 80,
        minLng: -180,
        maxLng: 180,
        centerLat: 0,
        centerLng: 0,
      },
      640,
      360
    );
    expect(globalZoom).toBe(2);

    // Antimeridian wrap: 170°E to 170°W is a 20° span (zoom 6), not 340° (zoom 2)
    const datelineZoom = fitBoundsZoom(
      {
        minLat: 10,
        maxLat: 12,
        minLng: 170,
        maxLng: -170,
        centerLat: 11,
        centerLng: 180,
      },
      1280,
      720
    );
    expect(datelineZoom).toBe(6);

    // Invalid viewport or padding values return safe fallback zoom 2
    const sampleBounds = {
      minLat: 28.55,
      maxLat: 28.68,
      minLng: 77.14,
      maxLng: 77.28,
      centerLat: 28.615,
      centerLng: 77.21,
    };
    expect(fitBoundsZoom(sampleBounds, -100, 720)).toBe(2);
    expect(fitBoundsZoom(sampleBounds, NaN, 720)).toBe(2);
    expect(fitBoundsZoom(sampleBounds, 1280, 720, -0.5)).toBe(2);
    expect(fitBoundsZoom(sampleBounds, 1280, 720, NaN)).toBe(2);
  });

  test('projectToCanvas centers correctly and wraps antimeridian', () => {
    const center = projectToCanvas(28.6139, 77.209, 28.6139, 77.209, 12, 1280, 720, 640, 360);
    expect(center.x).toBeCloseTo(640, 4);
    expect(center.y).toBeCloseTo(360, 4);

    // Point just east of 180° (at -179°) should sit slightly to the right of +179°
    const across = projectToCanvas(0, -179, 0, 179, 4, 1000, 500, 500, 250);
    expect(across.x).toBeGreaterThan(500);
    expect(across.x).toBeLessThan(650);

    const zeroStatic = projectToCanvas(28.6, 77.2, 28.6, 77.2, 10, 1280, 720, 0, 0);
    expect(Number.isFinite(zeroStatic.x)).toBe(true);
    expect(Number.isFinite(zeroStatic.y)).toBe(true);
  });

  test('mercatorCenterLat sits between min and max latitude', () => {
    const mid = mercatorCenterLat(10, 60);
    expect(mid).toBeGreaterThan(35); // Mercator shifts north slightly for northern hemisphere
    expect(mid).toBeLessThan(60);
  });
});

describe('isometric 3D projection helpers', () => {
  test('center stays anchored at z=0 and lifts upward as z increases', () => {
    const base = projectIsometric(640, 360, 0, 640, 360);
    const lifted = projectIsometric(640, 360, 1, 640, 360);

    expect(base.x).toBeCloseTo(640, 6);
    expect(base.y).toBeCloseTo(360, 6);
    expect(lifted.x).toBeCloseTo(640, 6);
    expect(lifted.y).toBeCloseTo(360 - 64, 6);
    expect(Number.isFinite(base.depth)).toBe(true);
    expect(Number.isFinite(lifted.depth)).toBe(true);
  });

  test('respects custom tilt, rotation, scale, and elevationPx', () => {
    const pFlat = projectIsometric(740, 460, 0, 640, 360, { tiltDeg: 0, rotationDeg: 0, scaleX: 1, scaleY: 0.56 });
    const pTilted = projectIsometric(740, 460, 0, 640, 360, { tiltDeg: 52, rotationDeg: 0, scaleX: 1, scaleY: 0.56 });
    expect(Math.abs(pTilted.y - 360)).toBeLessThan(Math.abs(pFlat.y - 360));

    const pRot = projectIsometric(740, 360, 0.5, 640, 360, { rotationDeg: -30, elevationPx: 80 });
    expect(pRot.x).not.toBeCloseTo(740, 2);
    expect(pRot.y).toBeLessThan(360);
    expect(Number.isFinite(pRot.x)).toBe(true);
    expect(Number.isFinite(pRot.y)).toBe(true);

    // Varying tiltDeg without explicit scaleY monotonically foreshortens Y
    const t0 = projectIsometric(640, 460, 0, 640, 360, { tiltDeg: 0, rotationDeg: 0 });
    const t30 = projectIsometric(640, 460, 0, 640, 360, { tiltDeg: 30, rotationDeg: 0 });
    const t52 = projectIsometric(640, 460, 0, 640, 360, { tiltDeg: 52, rotationDeg: 0 });
    expect(Math.abs(t0.y - 360)).toBeCloseTo(100, 4);
    expect(Math.abs(t30.y - 360)).toBeLessThan(Math.abs(t0.y - 360));
    expect(Math.abs(t52.y - 360)).toBeLessThan(Math.abs(t30.y - 360));

    // Explicit tiltDeg: 0 with scaleY: 1 produces 1.0 (not 1.624x stretch)
    const unitFlat = projectIsometric(640, 460, 0, 640, 360, {
      tiltDeg: 0,
      rotationDeg: 0,
      scaleX: 1,
      scaleY: 1,
    });
    expect(unitFlat.y).toBeCloseTo(460, 4);

    // Default config keeps scaleY = 0.56
    const def = projectIsometric(640, 460, 0, 640, 360, { rotationDeg: 0 });
    expect(def.y - 360).toBeCloseTo(56, 4);

    // Elevated point sorts in front of ground point at identical (flatX, flatY)
    const ground = projectIsometric(700, 400, 0, 640, 360);
    const elevated = projectIsometric(700, 400, 1, 640, 360);
    expect(elevated.depth).toBeGreaterThan(ground.depth);
  });

  test('handles non-finite inputs gracefully without NaN', () => {
    const p = projectIsometric(NaN, Infinity, -Infinity, 500, 300);
    expect(Number.isFinite(p.x)).toBe(true);
    expect(Number.isFinite(p.y)).toBe(true);
    expect(Number.isFinite(p.depth)).toBe(true);
  });

  test('sortByDepth sorts ascending and does not mutate input', () => {
    const input = [
      { id: 'front', depth: 40 },
      { id: 'back', depth: -10 },
      { id: 'mid', depth: 5 },
    ];
    const sorted = sortByDepth(input);
    expect(sorted.map((item) => item.id)).toEqual(['back', 'mid', 'front']);
    expect(input.map((item) => item.id)).toEqual(['front', 'back', 'mid']);

    // Total order safety with NaN and ±Infinity
    const nonFinite = [
      { id: 'nan', depth: NaN },
      { id: 'posInf', depth: Infinity },
      { id: 'five', depth: 5 },
      { id: 'negInf', depth: -Infinity },
      { id: 'negTwo', depth: -2 },
    ];
    expect(sortByDepth(nonFinite).map((item) => item.id)).toEqual([
      'negInf',
      'negTwo',
      'five',
      'posInf',
      'nan',
    ]);
  });
});
