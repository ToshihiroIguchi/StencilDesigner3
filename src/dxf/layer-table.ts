import { decodeUnicodeEscapes } from './mtext';

// Minimal reader for the DXF LAYER table. dxf-parser drops the lock flag,
// linetype, plot flag and lineweight, and treats "frozen in new viewports" as
// frozen, so the table is read directly from the file text.

export interface DxfLayerRecord {
  name: string;
  /** ACI color; negative means the layer is turned off. */
  colorIndex?: number;
  /** 24-bit 0xRRGGBB color, which takes precedence over the ACI color. */
  trueColor?: number;
  frozen: boolean;
  locked: boolean;
  lineType?: string;
  plot?: boolean;
  lineweight?: number;
  /** Set when the file was written by this app with the layer marked as an aperture layer. */
  isAperture?: boolean;
}

/** Yields [group code, trimmed value] pairs without splitting the whole file into lines. */
function* groups(text: string): Generator<[number, string]> {
  let pos = 0;
  const nextLine = (): string => {
    const end = text.indexOf('\n', pos);
    const line = text.slice(pos, end < 0 ? text.length : end);
    pos = end < 0 ? text.length : end + 1;
    return line.trim();
  };
  while (pos < text.length) {
    const code = nextLine();
    const value = nextLine();
    yield [Number.parseInt(code, 10), value];
  }
}

/** Returns the records of the LAYER table, or an empty list if there is none. */
export function parseDxfLayerTable(text: string): DxfLayerRecord[] {
  const records: DxfLayerRecord[] = [];
  let current: DxfLayerRecord | null = null;
  let tableStarting = false;
  let inLayerTable = false;

  const flush = () => {
    if (current?.name) records.push(current);
    current = null;
  };

  for (const [code, value] of groups(text)) {
    if (!inLayerTable) {
      if (tableStarting && code === 2 && value === 'LAYER') inLayerTable = true;
      tableStarting = code === 0 && value === 'TABLE';
      continue;
    }
    if (code === 0) {
      flush();
      if (value !== 'LAYER') break; // ENDTAB
      current = { name: '', frozen: false, locked: false };
      continue;
    }
    if (!current) continue; // table header groups (e.g. the record count in group 70)
    switch (code) {
      case 2: current.name = decodeUnicodeEscapes(value); break;
      case 6: current.lineType = value; break;
      case 62: current.colorIndex = Number.parseInt(value, 10); break;
      case 70: {
        const flags = Number.parseInt(value, 10);
        current.frozen = (flags & 1) !== 0;
        current.locked = (flags & 4) !== 0;
        break;
      }
      case 290: current.plot = Number.parseInt(value, 10) !== 0; break;
      case 370: current.lineweight = Number.parseInt(value, 10); break;
      case 420: current.trueColor = Number.parseInt(value, 10); break;
      case 1000: if (value === 'APERTURE') current.isAperture = true; break;
    }
  }
  flush();
  // A file written by this app states the flag for every layer; others rely on name heuristics.
  if (/^STENCILDESIGNER3\s*$/m.test(text)) {
    for (const r of records) r.isAperture = r.isAperture ?? false;
  }
  return records;
}
