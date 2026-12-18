import { describe, expect, it } from 'vitest';
import { pathMatrices, pathStations } from '../../src/features/pattern/path';
import { originPlaneFrame } from '../../src/math/frame';
import { transformPoint4 } from '../../src/math/mat4';
import type { ProfileSegment } from '../../src/sketch/profiles';

const L = (ax: number, ay: number, bx: number, by: number): ProfileSegment => ({ kind: 'line', entityId: 'l', start: { x: ax, y: ay }, end: { x: bx, y: by } });
/** Deux lignes en équerre : 0,0 → 100,0 → 100,50 (150 mm). */
const ELBOW = [L(0, 0, 100, 0), L(100, 0, 100, 50)];

describe('répétition le long d’un chemin', () => {
  it('répartit les exemplaires sur plusieurs lignes, du début au bout', () => {
    const r = pathStations(ELBOW, false, { count: 4, fit: true, spacing: 0, reversed: false });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.length).toBeCloseTo(150);
    const pts = r.stations.map((s) => [Math.round(s.point.x), Math.round(s.point.y)]);
    expect(pts).toEqual([[0, 0], [50, 0], [100, 0], [100, 50]]);
    expect(r.stations[3]!.angle).toBeCloseTo(Math.PI / 2);
  });

  it('espace les exemplaires, refuse un chemin trop court, part de l’autre bout', () => {
    const r = pathStations(ELBOW, false, { count: 3, fit: false, spacing: 60, reversed: false });
    expect(r.ok && r.stations.map((s) => [s.point.x, Math.round(s.point.y)])).toEqual([[0, 0], [60, 0], [100, 20]]);
    expect(pathStations(ELBOW, false, { count: 4, fit: false, spacing: 60, reversed: false })).toMatchObject({ ok: false, reason: 'too-short' });
    const back = pathStations(ELBOW, false, { count: 2, fit: true, spacing: 0, reversed: true });
    expect(back.ok && back.stations[0]!.point).toEqual({ x: 100, y: 50 });
  });

  it('fait le tour d’un cercle sans doubler l’original', () => {
    const circle: ProfileSegment = { kind: 'circle', entityId: 'c', center: { x: 0, y: 0 }, radius: 10, clockwise: false };
    const r = pathStations([circle], true, { count: 4, fit: true, spacing: 0, reversed: false });
    expect(r.ok && r.stations.map((s) => [Math.round(s.point.x) + 0, Math.round(s.point.y) + 0])).toEqual([[10, 0], [0, 10], [-10, 0], [0, -10]]);
  });

  it('place et tourne les copies dans le plan de l’esquisse', () => {
    const r = pathStations(ELBOW, false, { count: 2, fit: true, spacing: 0, reversed: false });
    if (!r.ok) throw new Error('chemin');
    const frame = originPlaneFrame('XZ');
    const [turned] = pathMatrices(frame, r.stations, true);
    const [moved] = pathMatrices(frame, r.stations, false);
    // L'original au début (0, 0, 0) part au bout (X 100, Z 50) ; un point 5 mm plus loin sur le
    // chemin (X 5) suit le chemin, qui y monte selon Z.
    const p = transformPoint4(turned!.matrix, { x: 5, y: 0, z: 0 });
    expect([p.x, p.y, p.z].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([100, 0, 55]);
    const q = transformPoint4(moved!.matrix, { x: 5, y: 0, z: 0 });
    expect([q.x, q.y, q.z].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([105, 0, 50]);
  });
});
