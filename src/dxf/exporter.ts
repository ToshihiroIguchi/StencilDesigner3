import { DIMENSIONS_LAYER, type Polygon, type Ring, type Layer, type Annotation, type Dimension, type Point } from '../types';
import { resolveDimension } from '../core/dimension-resolve';
import { ARROW_HALF_ANGLE, layoutDimension, type DimStyle } from '../core/dimension-layout';
import { arrangeDimLabels } from '../core/dimension-labels';
import { CHAR_ASPECT, LINE_RATIO } from '../core/annotation-layout';
import { DxfDocument } from './document';
import { ringToArcVertices } from './arc-fit';

function umToMm(v: number): number { return v / 1000; }

function escapeMtext(raw: string): string {
  let out = '';
  for (const ch of raw) {
    if (ch === '\\') { out += '\\\\'; }
    else if (ch === '{') { out += '\\{'; }
    else if (ch === '}') { out += '\\}'; }
    else if (ch === '\n') { out += '\\P'; }
    else if (ch === '%') { out += '\\U+0025'; } // keeps a literal "%%d" from reading as a degree sign
    else { out += ch; } // AC1021 files are UTF-8
  }
  return out;
}

/** Adds an MTEXT entity. `rotated` reads from bottom to top. */
function writeMtext(
  doc: DxfDocument, layer: string, position: Point, heightUm: number, attachment: number,
  content: string, rotated = false,
): void {
  const add = doc.addEntity('MTEXT', layer, 'AcDbMText');
  add([10, umToMm(position.x).toFixed(6)], [20, umToMm(-position.y).toFixed(6)], [30, '0.0']);
  add([40, umToMm(heightUm).toFixed(6)], [71, attachment]);
  // Group 3 holds continuation chunks (max 250 chars each), group 1 holds the final chunk
  let remaining = content;
  while (remaining.length > 250) {
    add([3, remaining.slice(0, 250)]);
    remaining = remaining.slice(250);
  }
  add([1, remaining]);
  // Rotation as an X-axis direction vector: unlike group 50, its unit is unambiguous.
  if (rotated) add([11, '0.0'], [21, '1.0'], [31, '0.0']);
  add([73, 2], [44, LINE_RATIO]); // line spacing: exactly, factor
}

export interface DxfExportOptions {
  aperturesOnly?: boolean;
  includeAnnotations?: boolean;
  includeDimensions?: boolean;
  displayUnit?: 'mm' | 'um';
  /** Write circular runs as LWPOLYLINE bulge arcs instead of straight segments. Default true. */
  arcs?: boolean;
}

function roundPoint(p: Point): Point {
  return { x: Math.round(p.x), y: Math.round(p.y) };
}

function writeLine(doc: DxfDocument, p1: Point, p2: Point, layer: string): void {
  doc.addEntity('LINE', layer, 'AcDbLine')(
    [10, umToMm(p1.x).toFixed(6)], [20, umToMm(-p1.y).toFixed(6)], [30, '0.0'],
    [11, umToMm(p2.x).toFixed(6)], [21, umToMm(-p2.y).toFixed(6)], [31, '0.0'],
  );
}

/** Dimension decoration sizes in world µm. */
const DIM_STYLE: DimStyle = {
  arrowLen: 1500, arrowHalfAngle: ARROW_HALF_ANGLE, extGap: 800, extOver: 800, textGap: 2000, textHeight: 2500,
};

export function exportDxf(
  polygons: Polygon[],
  layers: Layer[],
  annotations: Annotation[] = [],
  dimensionsOrOptions?: Dimension[] | DxfExportOptions,
  maybeOptions?: DxfExportOptions
): string {
  let dimensions: Dimension[] = [];
  let options: DxfExportOptions = { aperturesOnly: true, includeAnnotations: true, includeDimensions: true, displayUnit: 'mm' };

  if (Array.isArray(dimensionsOrOptions)) {
    dimensions = dimensionsOrOptions;
    options = { ...options, ...maybeOptions };
  } else if (dimensionsOrOptions) {
    options = { ...options, ...dimensionsOrOptions };
  }

  const allLayers = [...layers];
  if (dimensions.length > 0 && !allLayers.some((l) => l.name === 'DIMENSIONS')) {
    allLayers.push({ ...DIMENSIONS_LAYER });
  }

  const doc = new DxfDocument();
  const arcs = options.arcs !== false;

  const apertureNames = new Set(allLayers.filter((l) => l.isAperture).map((l) => l.name));
  const layerMap = new Map(allLayers.map((l) => [l.name, l]));
  for (const poly of polygons) {
    if (options.aperturesOnly && !apertureNames.has(poly.layer)) continue;
    // Hidden layers are not exported (consistent with the PDF exporter).
    if (layerMap.get(poly.layer)?.visible === false) continue;
    writeLwPolyline(doc, poly.outer, poly.layer, true, arcs);
    for (const hole of poly.holes) writeLwPolyline(doc, hole, poly.layer, true, arcs);
  }
  if (options.includeAnnotations !== false) {
    for (const ann of annotations) {
      if (!ann.text.trim()) continue;
      const layer = layerMap.get(ann.layer);
      if (layer && !layer.visible) continue;
      writeMtext(doc, ann.layer, ann.origin, ann.heightUm, 1 /* top left */, escapeMtext(ann.text));
    }
  }
  if (options.includeDimensions !== false) {
    const unit = options.displayUnit ?? 'mm';
    const items = dimensions
      .filter((dim) => layerMap.get(dim.layer)?.visible !== false)
      .map((dim) => {
        const { p1, p2 } = resolveDimension(dim, polygons);
        return { layer: dim.layer, layout: layoutDimension(dim.kind, p1, p2, dim.offset, polygons, unit, DIM_STYLE) };
      });
    arrangeDimLabels(items.map((i) => i.layout), {
      width: (text) => text.length * CHAR_ASPECT * DIM_STYLE.textHeight,
      height: DIM_STYLE.textHeight,
      gap: DIM_STYLE.extOver,
    });
    for (const { layer, layout } of items) {
      for (const [a, b] of layout.segments) {
        writeLine(doc, roundPoint(a), roundPoint(b), layer);
      }
      if (layout.label) {
        const { center, text, rotation } = layout.label;
        writeMtext(doc, layer, roundPoint(center), DIM_STYLE.textHeight, 5 /* middle center */,
          escapeMtext(text), rotation === 90);
      }
    }
  }
  return doc.serialize(allLayers);
}

function writeLwPolyline(doc: DxfDocument, ring: Ring, layer: string, closed: boolean, arcs: boolean): void {
  const add = doc.addEntity('LWPOLYLINE', layer, 'AcDbPolyline');
  const verts = arcs && closed
    ? ringToArcVertices(ring)
    : ring.map((p) => ({ x: p.x, y: -p.y, bulge: 0 }));
  add([90, verts.length], [70, closed ? 1 : 0]);
  for (const v of verts) {
    add([10, umToMm(v.x).toFixed(6)], [20, umToMm(v.y).toFixed(6)]);
    if (v.bulge !== 0) add([42, v.bulge.toFixed(9)]);
  }
}

/** Trigger browser download of the DXF text. */
export function downloadDxf(
  polygons: Polygon[],
  layers: Layer[],
  annotations: Annotation[] = [],
  dimensions: Dimension[] = [],
  filename = 'screen-plate.dxf',
  unit: 'mm' | 'um' = 'mm'
): void {
  const content = exportDxf(polygons, layers, annotations, dimensions, { displayUnit: unit });
  const blob = new Blob([content], { type: 'application/dxf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
