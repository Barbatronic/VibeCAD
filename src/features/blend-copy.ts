/**
 * Copies d'un congé ou d'un chanfrein (répétition, symétrie) : ses arêtes, repérées par leur
 * position, sont déplacées vers chaque exemplaire puis retrouvées sur la pièce, où le même congé
 * est refait. Un exemplaire dont l'arête n'existe pas (hors de la pièce) est ignoré.
 */
import type { Id } from '../domain/model';
import type { EdgeProbe, GeometryKernel, KernelShape } from '../geometry/kernel';
import type { Vec3 } from '../math/vec';
import type { BlendRecord } from './evaluation';

export type BlendCopyResult =
  | { status: 'ok'; shape: KernelShape; found: number; total: number }
  | { status: 'none' }
  | { status: 'failed'; detail: string };

/** Le congé `record` refait sur `shape` aux arêtes déplacées par chacune des `moves`. */
export function applyBlendCopies(kernel: GeometryKernel, shape: KernelShape, featureId: Id, record: BlendRecord, moves: ((p: Vec3) => Vec3)[]): BlendCopyResult {
  const probes: EdgeProbe[] = moves.flatMap((move) =>
    record.probes.map((p) => ({ points: p.points.map(move), length: p.length, ...(p.face ? { face: move(p.face) } : {}) })),
  );
  if (probes.length === 0) return { status: 'none' };
  const result = kernel.blend(shape, {
    featureId,
    kind: record.kind,
    edges: [],
    size: record.size,
    ...(record.size2 !== undefined ? { size2: record.size2 } : {}),
    ...(record.angle !== undefined ? { angle: record.angle } : {}),
    probes,
    skipMissing: true,
  });
  if (result.status === 'edges-lost') return { status: 'none' };
  if (result.status === 'failed') return result;
  return { status: 'ok', shape: result.shape, found: result.found, total: probes.length };
}

/** Reflet d'un point par rapport au plan (`origin`, `normal` unitaire). */
export function reflectPoint(origin: Vec3, normalIn: Vec3): (p: Vec3) => Vec3 {
  const l = Math.hypot(normalIn.x, normalIn.y, normalIn.z) || 1;
  const normal = { x: normalIn.x / l, y: normalIn.y / l, z: normalIn.z / l };
  return (p) => {
    const d = 2 * ((p.x - origin.x) * normal.x + (p.y - origin.y) * normal.y + (p.z - origin.z) * normal.z);
    return { x: p.x - d * normal.x, y: p.y - d * normal.y, z: p.z - d * normal.z };
  };
}
