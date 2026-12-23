// Conversion core for DWG import.
// Walks the DwgDatabase returned by LibreDWG, converts each entity into the
// intermediate representation (open segment list / closed ring list), and feeds
// it to buildImportResult.
//
// Coordinate convention: DWG is mm, Y-up. INSERT-expansion affine matrices are
// applied in mm space; µm rounding and the Y-flip happen only at the final step
// (CLAUDE.md: integer µm / Math.round required).
// Angles follow the DWG/libredwg convention (radians; verified empirically, spec
// §8). arcToPoints takes degrees, so we convert.

import type { Vertex } from '../types';
import { vertex } from '../core/vertex';
import {
  buildImportResult,
  resolveUnitScale,
  type ImportResult,
  type BuildImportOptions,
  createTextAnnotation,
  mtextAlignment,
  textAlignment,
  moveToReferencePaths,
  hiddenMarker,
  type ImportSegment,
  type ImportRing,
  type ImportAnnotation,
  solidOutline,
  type OpenPath,
  type TextAlignment,
} from '../dxf/importer';
import { decodeMtext, decodePercentCodes, decodeUnicodeEscapes } from '../dxf/mtext';
import type {
  DwgTextEntity, DwgTextBase, DwgAttribEntity, DwgMTextEntity, DwgSolidEntity, DwgLeaderEntity,
  DwgHatchEntity, DwgLineEdge, DwgArcEdge, DwgEllipseEdge, DwgSplineEdge,
} from '@mlightcad/libredwg-web';
import { getLibreDwg } from './libredwg';
import { lineweightFromDwgIndex } from '../core/lineweight';
import { rgbIntToHex } from '../dxf/aci';
import { flattenEntities, buildBlockMap, apply, isOcsMirrored, type Mat } from './blocks';
import { Dwg_File_Type } from '@mlightcad/libredwg-web';
import type {
  LibreDwgEx,
  DwgDatabase,
  DwgLineEntity,
  DwgArcEntity,
  DwgCircleEntity,
  DwgEllipseEntity,
  DwgSplineEntity,
  DwgLWPolylineEntity,
  DwgPolyline2dEntity,
  DwgPolyline3dEntity,
} from '@mlightcad/libredwg-web';
import {
  RAD2DEG,
  arcPointsMm,
  expandVertsMm,
  bsplinePointsMm,
  fitSplinePointsMm,
  ellipsePointsMm,
  type Pt,
} from '../core/curve-approx';

// Re-export for unit tests that import from this module
export { bsplinePointsMm, fitSplinePointsMm };

/**
 * Closed bit of a DWG LWPOLYLINE flag. This is not the DXF value: in DWG, bit 1 means
 * "has an extrusion direction", and a closed polyline stores 512 (often together with
 * 16, "has bulges", as in 528).
 */
const DWG_LWPOLYLINE_CLOSED = 512;
/**
 * Closed bit of DWG spline flags, which are not DXF group 70: there bit 1 means
 * "defined by fit points". Older files have no closed bit (8 or 9), so a spline whose
 * ends meet is closed as well.
 */
const DWG_SPLINE_CLOSED = 4;
/**
 * Vertex flag of a control point of a spline-fitted polyline. These points form the frame
 * of the curve and are not part of the drawn outline.
 */
const DWG_VERTEX_SPLINE_CONTROL = 16;

/** Vertices of a polyline that lie on its outline. */
function outlineVertices<T extends object>(verts: T[] | undefined): T[] {
  return (verts ?? []).filter((v) => !(((v as { flag?: number }).flag ?? 0) & DWG_VERTEX_SPLINE_CONTROL));
}

/** Applies the matrix to an mm-space point, then rounds to µm with scale and Y-flips into a Vertex. */
function toVertex(m: Mat, x: number, y: number, scale = 1000): Vertex | null {
  const p = apply(m, x, y);
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
  const ux = Math.round(p.x * scale), uy = Math.round(-p.y * scale);
  if (!Number.isFinite(ux) || !Number.isFinite(uy)) return null;
  return vertex(ux, uy);
}

/** Converts an mm-space point list to Vertices via matrix apply + scale µm/Y-flip. */
function toVertices(m: Mat, pts: Pt[], scale = 1000): Vertex[] {
  const out: Vertex[] = [];
  for (const p of pts) {
    const v = toVertex(m, p.x, p.y, scale);
    if (v) out.push(v);
  }
  return out;
}

/** Mirrors OCS polyline vertices into WCS for extrusion z<0 (x -> -x, bulge sign flips). */
function mirrorPolyVerts<T extends { x: number; y: number; bulge?: number }>(
  verts: T[], mirrored: boolean,
): Array<{ x: number; y: number; bulge?: number }> {
  if (!mirrored) return verts;
  return verts.map((v) => ({ x: -v.x, y: v.y, bulge: v.bulge === undefined ? undefined : -v.bulge }));
}


/** Builds consecutive segments [Vi, Vi+1] from a point list and pushes them into segments. */
function pushSegments(
  verts: Vertex[],
  layer: string,
  segments: Array<{ seg: [Vertex, Vertex]; layer: string }>,
): void {
  for (let i = 0; i < verts.length - 1; i++) {
    segments.push({ seg: [verts[i], verts[i + 1]], layer });
  }
}

/** Edge type codes of a hatch boundary. */
const HATCH_EDGE = { line: 1, arc: 2, ellipse: 3, spline: 4 } as const;

/** Boundary paths of a hatch as point lists in its object coordinates (mm). */
export function hatchOutlines(hatch: DwgHatchEntity): Pt[][] {
  const outlines: Pt[][] = [];
  for (const path of hatch.boundaryPaths ?? []) {
    if ('vertices' in path) {
      const pts = expandVertsMm(path.vertices ?? [], !!path.isClosed);
      if (pts.length >= 2) outlines.push(path.isClosed ? [...pts, pts[0]] : pts);
      continue;
    }
    for (const edge of path.edges ?? []) {
      // Clockwise arcs and ellipses store their angles mirrored.
      if (edge.type === HATCH_EDGE.line) {
        const e = edge as DwgLineEdge;
        outlines.push([e.start, e.end]);
      } else if (edge.type === HATCH_EDGE.arc) {
        const e = edge as DwgArcEdge;
        const [from, to] = e.isCCW ? [e.startAngle, e.endAngle] : [-e.endAngle, -e.startAngle];
        outlines.push(arcPointsMm(e.center.x, e.center.y, e.radius, from * RAD2DEG, to * RAD2DEG, true));
      } else if (edge.type === HATCH_EDGE.ellipse) {
        const e = edge as DwgEllipseEdge;
        const [from, to] = e.isCCW ? [e.startAngle, e.endAngle] : [-e.endAngle, -e.startAngle];
        outlines.push(ellipsePointsMm(
          e.center.x, e.center.y, e.end.x, e.end.y, e.lengthOfMinorAxis,
          from, to > from ? to : to + 2 * Math.PI,
        ));
      } else if (edge.type === HATCH_EDGE.spline) {
        const e = edge as DwgSplineEdge;
        const weights = e.controlPoints?.map((p) => p.weight ?? 1);
        const pts = e.knots?.length === (e.controlPoints?.length ?? 0) + e.degree + 1
          ? bsplinePointsMm(e.degree, e.controlPoints, e.knots, weights, false)
          : null;
        const fallback = e.controlPoints ?? [];
        if (pts) outlines.push(pts);
        else if (fallback.length >= 2) outlines.push(fallback);
      }
    }
  }
  return outlines;
}

/**
 * Pure function (WASM-independent) that converts a parsed DwgDatabase into an
 * ImportResult. Called by importDwg, and usable directly in tests by passing a DB.
 */
export function convertDwgDatabase(db: DwgDatabase, options: BuildImportOptions = {}): ImportResult {
  const segments: ImportSegment[] = [];
  const closedRings: ImportRing[] = [];
  const visibleIgnored: Record<string, number> = {};
  const hiddenIgnored: Record<string, number> = {};

  // Resolve units from header if present, falling back to options or mm default
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rawInsunits = (db.header as any)?.insunits ?? (db.header as any)?.$INSUNITS;
  const insunits = typeof rawInsunits === 'number' ? rawInsunits : undefined;
  const rawMeasurement = (db.header as any)?.measurement ?? (db.header as any)?.$MEASUREMENT; // eslint-disable-line @typescript-eslint/no-explicit-any
  const resolved = resolveUnitScale(insunits, typeof rawMeasurement === 'number' ? rawMeasurement : undefined);
  const scale = options.scale ?? resolved.scale;
  const unitName = options.unitName ?? resolved.unitName;

  const blockMap = buildBlockMap(db.tables?.BLOCK_RECORD?.entries ?? []);
  const placed = flattenEntities(db.entities ?? [], blockMap, visibleIgnored, hiddenIgnored);
  const annotations: ImportAnnotation[] = [];
  const referencePaths: OpenPath[] = [];
  let hiddenCount = Object.values(hiddenIgnored).reduce((n, c) => n + c, 0);
  /** Counts of the entity being converted. */
  let ignoredCounts = visibleIgnored;
  const ignore = (type: string) => { ignoredCounts[type] = (ignoredCounts[type] ?? 0) + 1; };
  /** Converts and records a text entity; (x, y) is its anchor in drawing space. */
  const addText = (
    type: string, matrix: Mat, text: string, at: { x: number; y: number } | undefined,
    height: number, align: TextAlignment, layer: string, extrusion?: { z?: number },
  ) => {
    if (!at || !text) return ignore(type);
    if (text.trim() === '') return;
    const x = isOcsMirrored(extrusion) ? -at.x : at.x;
    annotations.push(createTextAnnotation(text, matrix, x, at.y, height, align, layer, scale));
  };
  /** TEXT and ATTRIB share this layout. */
  const addSingleLineText = (type: string, matrix: Mat, t: DwgTextBase, layer: string) => {
    const aligned = !!(t.halign || t.valign);
    addText(
      type, matrix, decodePercentCodes(decodeUnicodeEscapes(t.text ?? '')),
      aligned ? t.endPoint : t.startPoint, t.textHeight ?? 0,
      textAlignment(t.halign, t.valign), layer, t.extrusionDirection,
    );
  };
  const addOutline = (matrix: Mat, pts: Pt[], layer: string) => {
    referencePaths.push({ layer, points: toVertices(matrix, pts, scale) });
  };

  for (const { entity, matrix, referenceOnly, hidden: hiddenEntity } of placed) {
    const layer = entity.layer ?? '0';
    // Bit 1 of the flags hides an attribute.
    const hidden = hiddenEntity
      || (entity.type === 'ATTRIB' && !!((entity as DwgAttribEntity).flags & 1));
    ignoredCounts = hidden ? hiddenIgnored : visibleIgnored;
    if (hidden) hiddenCount++;
    const markHidden = hiddenMarker({ segments, closedRings, referencePaths, annotations });
    const segmentStart = segments.length;
    const ringStart = closedRings.length;
    try {
      switch (entity.type) {
        case 'LINE': {
          const e = entity as DwgLineEntity;
          const a = toVertex(matrix, e.startPoint.x, e.startPoint.y, scale);
          const b = toVertex(matrix, e.endPoint.x, e.endPoint.y, scale);
          if (a && b) segments.push({ seg: [a, b], layer });
          break;
        }
        case 'LWPOLYLINE': {
          const e = entity as DwgLWPolylineEntity;
          const isClosed = !!(e.flag & DWG_LWPOLYLINE_CLOSED);
          const mm = expandVertsMm(mirrorPolyVerts(e.vertices ?? [], isOcsMirrored(e.extrusionDirection)), isClosed);
          const verts = toVertices(matrix, mm, scale);
          if (isClosed) closedRings.push({ ring: verts, layer });
          else pushSegments(verts, layer, segments);
          break;
        }
        case 'POLYLINE2D': {
          const e = entity as DwgPolyline2dEntity;
          const isClosed = !!(e.flag & 1);
          const mm = expandVertsMm(mirrorPolyVerts(outlineVertices(e.vertices), isOcsMirrored(e.extrusionDirection)), isClosed);
          const verts = toVertices(matrix, mm, scale);
          if (isClosed) closedRings.push({ ring: verts, layer });
          else pushSegments(verts, layer, segments);
          break;
        }
        case 'POLYLINE3D': {
          const e = entity as DwgPolyline3dEntity;
          const isClosed = !!(e.flag & 1);
          const mm: Pt[] = outlineVertices(e.vertices).map((v) => ({ x: v.x, y: v.y }));
          const verts = toVertices(matrix, mm, scale);
          if (isClosed) closedRings.push({ ring: verts, layer });
          else pushSegments(verts, layer, segments);
          break;
        }
        case 'ARC': {
          const e = entity as DwgArcEntity;
          const mirrored = isOcsMirrored(e.extrusionDirection);
          // Mirror x -> -x: angle t maps to pi - t, so the CCW sweep s..e becomes pi-e .. pi-s.
          const mm = mirrored
            ? arcPointsMm(-e.center.x, e.center.y, e.radius, (Math.PI - e.endAngle) * RAD2DEG, (Math.PI - e.startAngle) * RAD2DEG, true)
            : arcPointsMm(e.center.x, e.center.y, e.radius, e.startAngle * RAD2DEG, e.endAngle * RAD2DEG, true);
          pushSegments(toVertices(matrix, mm, scale), layer, segments);
          break;
        }
        case 'CIRCLE': {
          const e = entity as DwgCircleEntity;
          const cx = isOcsMirrored(e.extrusionDirection) ? -e.center.x : e.center.x;
          const mm = arcPointsMm(cx, e.center.y, e.radius, 0, 360, true);
          const verts = toVertices(matrix, mm.slice(0, -1), scale);
          closedRings.push({ ring: verts, layer });
          break;
        }
        case 'ELLIPSE': {
          const e = entity as DwgEllipseEntity;
          const isFull = Math.abs((e.endAngle - e.startAngle) - 2 * Math.PI) < 1e-6
            || (Math.abs(e.startAngle) < 1e-9 && (Math.abs(e.endAngle) < 1e-9 || Math.abs(e.endAngle - 2 * Math.PI) < 1e-6));
          // Ellipse center/axis are WCS; with extrusion z<0 the sweep runs clockwise
          // seen from +Z, i.e. parameter t maps to -t (a partial arc s..e becomes -e..-s).
          const flip = isOcsMirrored(e.extrusionDirection) && !isFull;
          const mm = ellipsePointsMm(
            e.center.x, e.center.y,
            e.majorAxisEndPoint.x, e.majorAxisEndPoint.y,
            e.axisRatio,
            flip ? -e.endAngle : e.startAngle,
            flip ? -e.startAngle : (isFull ? e.startAngle + 2 * Math.PI : e.endAngle),
          );
          if (isFull) {
            const ring = toVertices(matrix, mm.slice(0, -1), scale);
            closedRings.push({ ring, layer });
          } else {
            pushSegments(toVertices(matrix, mm, scale), layer, segments);
          }
          break;
        }
        case 'SPLINE': {
          const e = entity as DwgSplineEntity;
          const isClosed = !!(e.flag & DWG_SPLINE_CLOSED);
          let mm: Pt[] | null = null;

          if ((e.controlPoints?.length ?? 0) >= 2
            && e.knots?.length === (e.controlPoints.length + e.degree + 1)) {
            mm = bsplinePointsMm(
              e.degree,
              e.controlPoints.map((p) => ({ x: p.x, y: p.y })),
              e.knots,
              e.weights,
              isClosed,
            );
          }

          if (mm === null && (e.fitPoints?.length ?? 0) >= 2) {
            mm = fitSplinePointsMm(
              e.fitPoints.map((p) => ({ x: p.x, y: p.y })),
              isClosed,
            );
          }

          if (mm === null) {
            const src = (e.fitPoints?.length ?? 0) >= 2 ? e.fitPoints : (e.controlPoints ?? []);
            if (src.length < 2) break;
            mm = src.map((p) => ({ x: p.x, y: p.y }));
          }

          if (mm.length < 2) break;
          const verts = toVertices(matrix, mm, scale);
          const endsMeet = verts.length > 1
            && verts[0].x === verts[verts.length - 1].x
            && verts[0].y === verts[verts.length - 1].y;
          // Three corners besides the repeated end are needed to enclose an area.
          if (isClosed || (endsMeet && verts.length > 3)) {
            closedRings.push({ ring: endsMeet ? verts.slice(0, -1) : verts, layer });
          } else {
            pushSegments(verts, layer, segments);
          }
          break;
        }
        case 'TEXT': {
          addSingleLineText(entity.type, matrix, entity as DwgTextEntity, layer);
          break;
        }
        case 'ATTRIB': {
          addSingleLineText(entity.type, matrix, (entity as DwgAttribEntity).text, layer);
          break;
        }
        case 'MTEXT': {
          const e = entity as DwgMTextEntity;
          addText(
            entity.type, matrix, decodeMtext(e.text ?? ''), e.insertionPoint, e.textHeight ?? 0,
            mtextAlignment(e.attachmentPoint), layer,
          );
          break;
        }
        case 'SOLID':
        case 'TRACE': {
          const e = entity as DwgSolidEntity;
          const mirrored = isOcsMirrored(e.extrusionDirection);
          const corners = [e.corner1, e.corner2, e.corner3, e.corner4 ?? e.corner3]
            .map((p) => ({ x: mirrored ? -p.x : p.x, y: p.y }));
          addOutline(matrix, solidOutline(corners), layer);
          break;
        }
        case 'LEADER': {
          const e = entity as DwgLeaderEntity;
          addOutline(matrix, e.vertices ?? [], layer);
          break;
        }
        case 'HATCH': {
          const e = entity as DwgHatchEntity;
          const mirrored = isOcsMirrored(e.extrusionDirection);
          const outlines = hatchOutlines(e);
          if (outlines.length === 0) ignore(entity.type);
          for (const pts of outlines) {
            addOutline(matrix, mirrored ? pts.map((p) => ({ x: -p.x, y: p.y })) : pts, layer);
          }
          break;
        }
        default: {
          // Definition points of a dimension are not drawn.
          if (!(referenceOnly && entity.type === 'POINT')) ignore(entity.type);
          break;
        }
      }
      if (referenceOnly) moveToReferencePaths(segments, segmentStart, closedRings, ringStart, referencePaths);
      if (hidden) markHidden();
    } catch {
      ignore('_error');
    }
  }

  const layerEntries = db.tables?.LAYER?.entries ?? [];
  const rawLayers = layerEntries.map((l) => ({
    name: l.name,
    colorIndex: l.off ? -Math.abs(l.colorIndex ?? 7) : (l.colorIndex ?? 7),
    // libredwg-web reports a true color as index 256 plus the RGB value.
    color: l.colorIndex === 256 ? rgbIntToHex(l.color) : undefined,
    frozen: !!l.frozen,
    lineType: l.lineType,
    lineweight: lineweightFromDwgIndex(l.lineweight),
    locked: !!l.locked,
    plot: l.plotFlag !== 0,
  }));

  return buildImportResult(segments, closedRings, rawLayers, {
    ...options, unitName, scale, referencePaths, annotations,
    ignoredCounts: visibleIgnored, hiddenIgnoredCounts: hiddenIgnored, hiddenCount,
    unitAssumed: options.scale === undefined && resolved.assumed,
    unitUnsupportedCode: resolved.unsupportedCode,
  });
}

/** Binary version code of R2000, the first DWG format that stores layer lineweights. */
const R2000_VERSION = 0x16;
/** DWG lineweight index meaning "Default". */
const DEFAULT_LINEWEIGHT_INDEX = 31;

/**
 * Runs lib.convert, then fills in what older formats do not store: libredwg-web
 * reads a pre-R2000 layer lineweight as index 0 (0.00 mm) instead of Default.
 */
export function convertDwg(lib: LibreDwgEx, dwg: Parameters<LibreDwgEx['convert']>[0]): DwgDatabase {
  const db = lib.convert(dwg);
  if (lib.dwg_get_version_type(dwg).version < R2000_VERSION) {
    for (const layer of db.tables.LAYER.entries) layer.lineweight = DEFAULT_LINEWEIGHT_INDEX;
  }
  return db;
}

/** Parses a DWG file (ArrayBuffer) and returns an ImportResult. */
export async function importDwg(buf: ArrayBuffer, options: BuildImportOptions = {}): Promise<ImportResult> {
  const lib = await getLibreDwg();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let dwg: any;
  try {
    dwg = lib.dwg_read_data(buf, Dwg_File_Type.DWG);
    const db = convertDwg(lib, dwg);
    return convertDwgDatabase(db, options);
  } finally {
    if (dwg !== undefined) {
      try {
        lib.dwg_free(dwg);
      } catch {
        // Freeing failure is non-fatal; ignore.
      }
    }
  }
}
