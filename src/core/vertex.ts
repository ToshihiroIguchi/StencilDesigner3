import type { Vertex } from '../types';

let _counter = 0;
// Built once per module instance; the random part separates the main thread from workers.
const _prefix = `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}_`;

export function vertex(x: number, y: number, id?: string): Vertex {
  return {
    x: Math.round(x),
    y: Math.round(y),
    id: id ?? _prefix + (_counter++).toString(36),
  };
}
