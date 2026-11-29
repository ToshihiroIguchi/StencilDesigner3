import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

describe('vendored LibreDWG WASM', () => {
  it('matches the binary shipped with the installed package', () => {
    const read = (file: string) => readFileSync(path.resolve(file));
    const vendored = read('src/dwg/libredwg-web.wasm');
    const packaged = read('node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm');
    // The JavaScript glue and the .wasm must come from the same release.
    expect(vendored.equals(packaged)).toBe(true);
  });
});
