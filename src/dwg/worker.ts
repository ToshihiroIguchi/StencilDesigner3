// Web Worker that parses DWG off the main thread. See protocol.ts for the messages.
// The WASM is loaded inside this worker so the main thread is never blocked.

import { importDwg } from './importer';
import { createDwgSession } from './session';
import type { DwgRequest } from './protocol';

const handle = createDwgSession((buf) => importDwg(buf));

self.onmessage = async (e: MessageEvent<DwgRequest>) => {
  // Responses are composed only of plain objects (Polygon/Layer/etc.).
  const response = await handle(e.data);
  if (response) (self as unknown as Worker).postMessage(response);
};
