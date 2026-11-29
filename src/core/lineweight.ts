/** Standard DXF/DWG lineweights in 0.01 mm units, ordered by their DWG enum index. */
export const STANDARD_LINEWEIGHTS: readonly number[] = [
  0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211,
];

/** Returns the value if it is a standard lineweight, otherwise -1 (default). */
export function sanitizeLineweight(value: number | undefined): number {
  return value !== undefined && STANDARD_LINEWEIGHTS.includes(value) ? value : -1;
}

/** Maps a DWG lineweight index to 0.01 mm units. ByLayer / ByBlock / Default (29-31) map to -1. */
export function lineweightFromDwgIndex(index: number | undefined): number {
  return index === undefined ? -1 : (STANDARD_LINEWEIGHTS[index] ?? -1);
}
