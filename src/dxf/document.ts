// The fixed structure of an AutoCAD 2007 (AC1021) DXF file: handles, symbol tables,
// blocks and the objects that CAD applications require. AC1021 text is UTF-8.
import { sanitizeLineweight } from '../core/lineweight';
import type { Layer, LineType } from '../types';
import { nearestAci } from './aci';

/** Dash lengths in mm; negative values are gaps and zero is a dot. */
const LINETYPES: Record<LineType, { description: string; pattern: number[] }> = {
  CONTINUOUS: { description: 'Solid line', pattern: [] },
  DASHED: { description: 'Dashed _ _ _', pattern: [12, -7] },
  HIDDEN: { description: 'Hidden __ __', pattern: [6, -3] },
  CENTER: { description: 'Center ____ _ ____', pattern: [31.75, -6.35, 6.35, -6.35] },
  PHANTOM: { description: 'Phantom ____  __  __', pattern: [31.75, -6.35, 6.35, -6.35, 6.35, -6.35] },
  DASHDOT: { description: 'Dash dot __.__.', pattern: [12.7, -6.35, 0, -6.35] },
};

/** Default lineweight of a layer record. */
const LINEWEIGHT_DEFAULT = -3;

/** Appends group code / value pairs. */
function push(out: string[], ...pairs: [number, string | number][]): void {
  for (const [code, value] of pairs) out.push(`${code}\n${value}`);
}

/** Registered application name for this app's extended data. */
const APP_NAME = 'STENCILDESIGNER3';

export class DxfDocument {
  private nextHandle = 1;
  private readonly entities: string[] = [];
  private readonly modelSpace = this.handle();

  private handle(): string {
    return (this.nextHandle++).toString(16).toUpperCase();
  }

  /** Starts an entity in model space and returns the list its own groups are appended to. */
  addEntity(type: string, layer: string, subclass: string): (...pairs: [number, string | number][]) => void {
    push(this.entities,
      [0, type], [5, this.handle()], [330, this.modelSpace],
      [100, 'AcDbEntity'], [8, layer], [100, subclass]);
    return (...pairs) => push(this.entities, ...pairs);
  }

  /** Assembles the file. Call once, after all entities have been added. */
  serialize(layers: Layer[]): string {
    const tables: string[] = [];
    const paperSpace = this.handle();
    const rootDict = this.handle();
    const groupDict = this.handle();
    const layoutDict = this.handle();
    const plotStyleDict = this.handle();
    const plotStyle = this.handle();
    const modelLayout = this.handle();
    const paperLayout = this.handle();

    const table = (name: string, count: number, records: (owner: string) => void, subclass?: string) => {
      const owner = this.handle();
      push(tables, [0, 'TABLE'], [2, name], [5, owner], [330, 0], [100, 'AcDbSymbolTable'], [70, count]);
      if (subclass) push(tables, [100, subclass]);
      records(owner);
      push(tables, [0, 'ENDTAB']);
    };
    const record = (type: string, owner: string, subclass: string, name: string, handle = this.handle()) => {
      // Dimension styles carry their handle in group 105 instead of 5.
      push(tables, [0, type], [type === 'DIMSTYLE' ? 105 : 5, handle], [330, owner],
        [100, 'AcDbSymbolTableRecord'], [100, subclass], [2, name]);
    };

    table('VPORT', 1, (owner) => {
      record('VPORT', owner, 'AcDbViewportTableRecord', '*Active');
      push(tables, [70, 0], [10, 0], [20, 0], [11, 1], [21, 1], [12, 0], [22, 0], [40, 1000], [41, 1.5]);
    });

    const usedTypes = new Set<LineType>(['CONTINUOUS', ...layers.map((l) => l.linetype)]);
    const lineTypes = [...usedTypes].filter((name) => LINETYPES[name]);
    table('LTYPE', lineTypes.length + 2, (owner) => {
      for (const name of ['ByBlock', 'ByLayer']) {
        record('LTYPE', owner, 'AcDbLinetypeTableRecord', name);
        push(tables, [70, 0], [3, ''], [72, 65], [73, 0], [40, 0]);
      }
      for (const name of lineTypes) {
        const { description, pattern } = LINETYPES[name];
        record('LTYPE', owner, 'AcDbLinetypeTableRecord', name);
        push(tables, [70, 0], [3, description], [72, 65], [73, pattern.length],
          [40, pattern.reduce((sum, v) => sum + Math.abs(v), 0)]);
        for (const length of pattern) push(tables, [49, length], [74, 0]);
      }
    });

    // Layer "0" must exist in every drawing.
    const allLayers: Layer[] = layers.some((l) => l.name === '0') ? layers : [{
      name: '0', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: -1,
      visible: true, locked: false, plot: true, isAperture: false,
    }, ...layers];
    table('LAYER', allLayers.length, (owner) => {
      for (const l of allLayers) {
        const aci = nearestAci(l.color);
        const lineweight = sanitizeLineweight(l.lineweight);
        record('LAYER', owner, 'AcDbLayerTableRecord', l.name);
        push(tables,
          [70, l.locked ? 4 : 0], [62, l.visible ? aci : -aci], [420, parseInt(l.color.slice(1, 7), 16)],
          [6, l.linetype], [290, l.plot ? 1 : 0],
          [370, lineweight >= 0 ? lineweight : LINEWEIGHT_DEFAULT], [390, plotStyle]);
        // Extended data keeps the aperture flag, which DXF has no field for.
        if (l.isAperture) push(tables, [1001, APP_NAME], [1000, 'APERTURE']);
      }
    });

    table('STYLE', 1, (owner) => {
      record('STYLE', owner, 'AcDbTextStyleTableRecord', 'Standard');
      push(tables, [70, 0], [40, 0], [41, 1], [50, 0], [71, 0], [42, 2.5], [3, 'txt'], [4, '']);
    });
    table('VIEW', 0, () => {});
    table('UCS', 0, () => {});
    table('APPID', 2, (owner) => {
      record('APPID', owner, 'AcDbRegAppTableRecord', 'ACAD');
      push(tables, [70, 0]);
      record('APPID', owner, 'AcDbRegAppTableRecord', APP_NAME);
      push(tables, [70, 0]);
    });
    table('DIMSTYLE', 1, (owner) => {
      record('DIMSTYLE', owner, 'AcDbDimStyleTableRecord', 'Standard');
      push(tables, [70, 0]);
    }, 'AcDbDimStyleTable');

    const spaces = [
      { name: '*Model_Space', handle: this.modelSpace, layout: modelLayout },
      { name: '*Paper_Space', handle: paperSpace, layout: paperLayout },
    ];
    table('BLOCK_RECORD', spaces.length, (owner) => {
      for (const space of spaces) {
        record('BLOCK_RECORD', owner, 'AcDbBlockTableRecord', space.name, space.handle);
        push(tables, [340, space.layout]);
      }
    });

    const blocks: string[] = [];
    for (const space of spaces) {
      push(blocks,
        [0, 'BLOCK'], [5, this.handle()], [330, space.handle], [100, 'AcDbEntity'], [8, '0'],
        [100, 'AcDbBlockBegin'], [2, space.name], [70, 0], [10, 0], [20, 0], [30, 0], [3, space.name], [1, ''],
        [0, 'ENDBLK'], [5, this.handle()], [330, space.handle], [100, 'AcDbEntity'], [8, '0'],
        [100, 'AcDbBlockEnd']);
    }

    const objects: string[] = [];
    const dictionary = (handle: string, owner: string | number, entries: [string, string][]) => {
      push(objects, [0, 'DICTIONARY'], [5, handle], [330, owner], [100, 'AcDbDictionary'], [281, 1]);
      for (const [name, target] of entries) push(objects, [3, name], [350, target]);
    };
    dictionary(rootDict, 0, [
      ['ACAD_GROUP', groupDict], ['ACAD_LAYOUT', layoutDict], ['ACAD_PLOTSTYLENAME', plotStyleDict],
    ]);
    dictionary(groupDict, rootDict, []);
    dictionary(layoutDict, rootDict, [['Model', modelLayout], ['Layout1', paperLayout]]);
    push(objects,
      [0, 'ACDBDICTIONARYWDFLT'], [5, plotStyleDict], [330, rootDict], [100, 'AcDbDictionary'], [281, 1],
      [3, 'Normal'], [350, plotStyle], [100, 'AcDbDictionaryWithDefault'], [340, plotStyle],
      [0, 'ACDBPLACEHOLDER'], [5, plotStyle], [330, plotStyleDict]);
    spaces.forEach((space, order) => {
      push(objects,
        [0, 'LAYOUT'], [5, space.layout], [330, layoutDict],
        [100, 'AcDbPlotSettings'], [1, ''], [4, 'A4'], [6, ''],
        [40, 0], [41, 0], [42, 0], [43, 0], [44, 297], [45, 210], [46, 0], [47, 0], [48, 0], [49, 0],
        [140, 0], [141, 0], [142, 1], [143, 1], [70, order === 0 ? 1024 : 0], [72, 1], [73, 0], [74, 5],
        [7, ''], [75, 16], [147, 1], [148, 0], [149, 0],
        [100, 'AcDbLayout'], [1, order === 0 ? 'Model' : 'Layout1'], [70, 1], [71, order],
        [10, 0], [20, 0], [11, 297], [21, 210], [12, 0], [22, 0], [32, 0],
        [14, 0], [24, 0], [34, 0], [15, 0], [25, 0], [35, 0], [146, 0],
        [13, 0], [23, 0], [33, 0], [16, 1], [26, 0], [36, 0], [17, 0], [27, 1], [37, 0], [76, 0],
        [330, space.handle]);
    });

    // The handle seed must exceed every handle, so the header is written last.
    const header: string[] = [];
    push(header,
      [9, '$ACADVER'], [1, 'AC1021'],
      [9, '$DWGCODEPAGE'], [3, 'ANSI_1252'],
      [9, '$INSUNITS'], [70, 4], // millimetres
      [9, '$MEASUREMENT'], [70, 1],
      [9, '$HANDSEED'], [5, this.nextHandle.toString(16).toUpperCase()]);

    const section = (name: string, body: string[]) => ['0\nSECTION', `2\n${name}`, ...body, '0\nENDSEC'];
    return [
      ...section('HEADER', header),
      ...section('CLASSES', []),
      ...section('TABLES', tables),
      ...section('BLOCKS', blocks),
      ...section('ENTITIES', this.entities),
      ...section('OBJECTS', objects),
      '0\nEOF',
    ].join('\n');
  }
}
