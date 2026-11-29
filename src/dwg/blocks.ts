// 2x3 affine transform matrix and recursive INSERT (block reference) expansion.
//
// The matrix uses the column-vector convention [[a c e],[b d f]], mapping a
// point (x,y) to:
//   x' = a*x + c*y + e
//   y' = b*x + d*y + f
// Coordinates stay in DWG mm space (Y-up); µm rounding and the Y-flip are left
// to the importer's mapping helpers (the matrix stage composes in float).

import type { DwgEntity, DwgInsertEntity, DwgPoint3D, DwgBlockRecordTableEntry } from '@mlightcad/libredwg-web';

export interface Mat {
  a: number; b: number; c: number; d: number; e: number; f: number;
}

export function identity(): Mat {
  return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
}

/** Composition (m1 ∘ m2): applies m2 first, then m1. To push m1 onto child coords use multiply(parent, child). */
export function multiply(m1: Mat, m2: Mat): Mat {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f,
  };
}

/** Applies the matrix to point (x,y) in float (caller rounds to µm). */
export function apply(m: Mat, x: number, y: number): { x: number; y: number } {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}

/**
 * Builds the transform matrix for an INSERT entity.
 * Order of application: subtract the block origin (basePoint) → scale → rotate →
 * translate to the insertion point. That is M = T(insertionPoint) · R · S · T(-basePoint).
 * rotation is in radians (DWG/libredwg convention; verified empirically, spec §8).
 */
export function insertMatrix(ins: DwgInsertEntity, basePoint: DwgPoint3D): Mat {
  const sx = ins.xScale ?? 1;
  const sy = ins.yScale ?? 1;
  const rot = ins.rotation ?? 0;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const ip = ins.insertionPoint ?? { x: 0, y: 0 };
  const bx = basePoint?.x ?? 0;
  const by = basePoint?.y ?? 0;

  // 2x3 matrix with T(ip) · R · S expanded directly.
  // R·S = [[cos*sx, -sin*sy],[sin*sx, cos*sy]]
  const rs: Mat = {
    a: cos * sx, b: sin * sx,
    c: -sin * sy, d: cos * sy,
    e: ip.x, f: ip.y,
  };
  // Compose T(-basePoint) on the right so the base-point subtraction happens first.
  const tNegBase: Mat = { a: 1, b: 0, c: 0, d: 1, e: -bx, f: -by };
  return multiply(rs, tNegBase);
}

/** Builds a block-name → block-definition index. */
export function buildBlockMap(
  entries: DwgBlockRecordTableEntry[],
): Map<string, DwgBlockRecordTableEntry> {
  const map = new Map<string, DwgBlockRecordTableEntry>();
  for (const e of entries) {
    if (e?.name) {
      map.set(e.name, e);
      map.set(e.name.toUpperCase(), e);
      map.set(e.name.toLowerCase(), e);
    }
  }
  return map;
}

/** An entity paired with the accumulated transform to apply to its coordinates. */
export interface PlacedEntity {
  entity: DwgEntity;
  matrix: Mat;
}

const MAX_DEPTH = 16;

/** Mirror x -> -x: the OCS-to-WCS map for extrusion direction (0,0,-1). */
export const OCS_MIRROR_X: Mat = { a: -1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** True when the extrusion direction points down (z < 0), i.e. the OCS is x-mirrored. */
export function isOcsMirrored(ext: { z?: number } | undefined): boolean {
  return typeof ext?.z === 'number' && ext.z < 0;
}

/**
 * Walks an entity list, recursively expanding INSERTs into a flat list of
 * "placed" real entities. Non-INSERT entities are emitted as (entity, current matrix).
 * MINSERT (columnCount/rowCount > 1) is replicated by translation across rows×cols.
 * Paper space entities are skipped unless the drawing has no model space entities.
 * Cycles are guarded by `visited` (block-name set); runaway recursion by a depth limit.
 */
export function flattenEntities(
  entities: DwgEntity[],
  blockMap: Map<string, DwgBlockRecordTableEntry>,
): PlacedEntity[] {
  const out: PlacedEntity[] = [];
  const skipPaperSpace = entities.some((e) => !e.isInPaperSpace);

  function recurse(ents: DwgEntity[], matrix: Mat, visited: Set<string>, depth: number, parentLayer?: string): void {
    if (depth > MAX_DEPTH) return;
    for (const ent of ents) {
      if (skipPaperSpace && ent.isInPaperSpace) continue;
      // AutoCAD standard: entities on layer "0" inherit the layer of their parent INSERT
      const effectiveLayer = (ent.layer === '0' || !ent.layer) && parentLayer ? parentLayer : (ent.layer ?? '0');
      const resolvedEnt = ent.layer !== effectiveLayer ? { ...ent, layer: effectiveLayer } : ent;

      if (ent.type === 'INSERT') {
        const ins = ent as DwgInsertEntity;
        const blockName = ins.name;
        const block = blockMap.get(blockName) ?? (typeof blockName === 'string' ? (blockMap.get(blockName.toUpperCase()) ?? blockMap.get(blockName.toLowerCase())) : undefined);
        if (!block) continue;
        const blockKey = String(block.name ?? blockName).toUpperCase();
        if (visited.has(blockKey)) continue; // cycle guard (canonical name)
        const cols = Math.max(1, ins.columnCount ?? 1);
        const rows = Math.max(1, ins.rowCount ?? 1);
        const colSp = ins.columnSpacing ?? 0;
        const rowSp = ins.rowSpacing ?? 0;
        const rot = ins.rotation ?? 0;
        const cos = Math.cos(rot);
        const sin = Math.sin(rot);
        const baseM = insertMatrix(ins, block.basePoint);
        const nextVisited = new Set(visited);
        nextVisited.add(blockKey);
        const insLayer = effectiveLayer;

        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            // MINSERT grid offsets follow the block's rotation axis
            const lx = c * colSp;
            const ly = r * rowSp;
            const dx = lx * cos - ly * sin;
            const dy = lx * sin + ly * cos;
            const offset: Mat = { a: 1, b: 0, c: 0, d: 1, e: dx, f: dy };
            let cellM = multiply(offset, baseM);
            // OCS with extrusion z<0: arbitrary-axis x axis is (-1,0,0), y axis (0,1,0)
            if (isOcsMirrored(ins.extrusionDirection)) cellM = multiply(OCS_MIRROR_X, cellM);
            recurse(block.entities ?? [], multiply(matrix, cellM), nextVisited, depth + 1, insLayer);
          }
        }
      } else {
        out.push({ entity: resolvedEnt, matrix });
      }
    }
  }

  recurse(entities, identity(), new Set<string>(), 0);
  return out;
}
