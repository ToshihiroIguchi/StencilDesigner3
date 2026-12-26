# StencilDesigner3 Project Guidelines

## Project Overview
A browser-based 2D CAD editor for screen-printing mask design.
Static web app (SPA, pure front-end) with DXF / DWG import and DXF / PDF export. No backend required.

The release zip must run with Python 3.7+ only (`serve.py`, standard library, no `pip install`, no Node.js).

The product is for screen-printing plates (mesh), not metal stencils, despite its name.
Do not add stencil-only rules or wording (e.g. bridges in fonts).

## Tech Stack
- **Build:** Vite + TypeScript (strict mode)
- **Geometry:** integer µm coordinates, Clipper-lib for boolean ops
- **DXF:** `dxf-parser` (import), custom LWPOLYLINE & MTEXT writer (export)
- **DWG:** GNU LibreDWG via `@mlightcad/libredwg-web` (WebAssembly worker)
- **PDF:** `jspdf` (vector export with Noto Sans JP font embedding)
- **Fonts:** `opentype.js` (Noto Sans JP to aperture polygons)
- **Storage:** localforage (IndexedDB multi-document store & autosave)
- **Rendering:** HTML5 Canvas 2D
- **Tests:** Vitest (unit) + Playwright (E2E)

## Core Principles

### Integer geometry only
All coordinates in Point / Ring / Polygon are integers in micrometers (µm).
Use `Math.round()` whenever converting from float sources (mouse coords, DXF).

Bad:  `x = mouseX / zoom`  (float)
Good: `x = Math.round(mouseX / zoom)`  (integer)

### Topology safety
Always call `normalize()` after any geometric edit. A Polygon must have:
- `outer`: CCW ring, no self-intersections, no duplicates
- `holes`: CW rings, each inside outer

CCW means `signedArea2(ring) > 0`. Because Y+ is down, a CCW ring looks clockwise on screen.

`normalize()` does not guarantee all of this:
- It removes duplicate and collinear points, fixes ring orientation and drops degenerate holes.
- It throws if the outer ring is degenerate.
- It only logs a warning if the outer ring intersects itself. Check `hasSelfIntersection()` where that must be rejected.
- It does not check holes for self-intersection or for lying inside the outer ring.

### DXF as I/O only
Never use DXF entities as internal geometry. Always convert to Polygon on import.

### Command-based state
Every user action that changes the document must implement `Command { do(state), undo(state) }`.
View-only changes are NOT commands and not undoable: zoom, pan, snap on/off, display unit,
reference line visibility.

## Architecture

```
src/
  types.ts          — Point, Ring, Polygon, AppState, Command, Dimension, Annotation
  types/            — Type declarations for untyped libraries
  config.ts         — Application branding and file configuration
  normalize/        — Polygon cleanup (dedup, collinear removal, orientation)
  core/
    geometry.ts     — Shape factories, distance, DRC geometry helpers
    round-outline.ts — Curved parts of an outline, for DRC width measurement
    selection.ts    — Hit testing and snap point finding
    reference.ts    — Reference line (underlay) helpers
    transform.ts    — move/resize/copy/delete/array
    box-index.ts    — Spatial index over bounding boxes (ring nesting, DRC spacing)
    boolean.ts      — union/difference via Clipper-lib
    fillet.ts       — fillet corner rounding
    cut.ts          — line-based polygon slicing
    drc.ts          — Design Rule Check (aperture, spacing, overlap, min area, min corner angle)
    snap.ts         — Proximity smart snapping
    anchor-from-snap.ts — Snap to dimension anchor resolution
    dimension-resolve.ts — Dynamic dimension anchor tracking
    dimension-layout.ts — Dimension drawing layout shared by canvas, PDF and DXF
    dimension-labels.ts — Dimension label overlap avoidance
    annotation-layout.ts — Text note line positions and bounds
    plot-style.ts     — Layer colours, visibility and dash patterns shared by canvas and PDF
    centerline-geometry.ts — Parallel edge centerline computation
    curve-approx.ts — Arc / bulge / spline approximation shared by DXF and DWG import
    lineweight.ts   — Standard DXF / DWG lineweight table and mapping
    font-loader.ts  — OpenType font loading
    text-to-polygon.ts — Font glyph to aperture polygon conversion
    format.ts       — Coordinate formatting and mm/µm unit conversions
    vertex.ts       — Persistent vertex identity management
  state/
    commands.ts     — Concrete Command implementations
    history.ts      — Undo/redo stack (max 50)
    autosave.ts     — Preferences persistence via localforage
    docStore.ts     — Multi-document IndexedDB persistence and auto-save
  canvas/
    renderer.ts     — Canvas 2D rendering (grid, shapes, rulers, dimensions, DRC markers)
  tools/
    base.ts         — BaseTool abstract class & ToolContext
    select.ts       — Selection and move with proximity snap guidelines
    rect.ts         — Rectangle drawing and numeric placement
    circle.ts       — Circle drawing (polygon approximation)
    polygon.ts      — Free polygon drawing
    fillet.ts       — Fillet corner rounding tool
    text.ts         — Text-to-polygon placement tool
    cut.ts          — Slice / cut shapes along a line
    measure.ts      — Distance measurement tool
    dimension.ts    — Linear dimensioning (horizontal / vertical)
    centerline.ts   — Edge-to-edge centerline tool
    arrow.ts        — Leader arrow tool
    annotation.ts   — Text note annotation tool
    textarea-overlay.ts — Floating in-place text entry overlay helper
  dxf/
    importer.ts     — DXF text → Polygon[] pipeline
    exporter.ts     — Polygon[] → DXF LWPOLYLINE & MTEXT text
    document.ts     — AC1021 file structure (tables, blocks, objects, handles)
    aci.ts          — AutoCAD Color Index (ACI) lookup table
    encoding.ts     — DXF text decoding (UTF-8 / legacy code pages)
    arc-fit.ts      — Export-time circular arc detection (LWPOLYLINE bulges)
    endpoint-index.ts — Nearest free line end search for chaining
    exact-parts.ts  — Narrow parts whose lines must be joined at their exact ends
    loop-recovery.ts — Closed outlines recovered from lines that chaining left open (diagonals, doubled edges, split layers)
    layer-table.ts  — Minimal DXF LAYER table reader
    mtext.ts        — MTEXT / TEXT content decoding
  dwg/
    libredwg.ts     — Lazy WASM loader for GNU LibreDWG
    importer.ts     — DWG database → Polygon[] pipeline
    blocks.ts       — Affine transforms & recursive block expansion
    worker.ts       — Web Worker DWG decoding
    session.ts      — Worker request handling (keeps the source geometry for rebuilds)
    client.ts       — Main-thread side of the DWG worker
    protocol.ts     — Messages between the main thread and the DWG worker
  pdf/
    exporter.ts     — Vector A4 / A3 review drawing via jsPDF
    artwork.ts      — 1:1 aperture artwork
    paper.ts        — Paper sizes
    settings.ts     — Export dialog choices
  ui/
    app.ts          — Main App class tying everything together
    fileManager.ts  — Document manager modal controller
    layerPanel.ts   — Layer list and controls UI
    menus.ts        — Dropdown menus (File, Zoom presets)
    modals.ts       — Generic modal dialogs
    panelBindings.ts — Two-way properties panel bindings
    rightPanel.ts   — Right panel section visibility manager
    tabGuard.ts     — Warning when the app is open in another tab
  main.ts           — Entry point
  styles.css        — Application styling
```

## Coordinate System
- World: µm integers, Y+ = down (screen convention)
- Canvas: pixels, transformed by `zoom` and `(panX, panY)`
- `canvasToWorld(px, py, vt)` and `worldToCanvas(wx, wy, vt)` for conversion

## Prohibited
- Do not skip `normalize()` after edits
- No `any` types unless interfacing with external JS libraries (mark with comment)

## Language
- Conduct all chat interactions with the user in Japanese. Code, comments, documentation, UI strings, and identifiers must all be in standard English.
- Git commit messages and pull request content (titles AND bodies) must be written entirely in English. Do not include Japanese in commit messages or PR descriptions, even when quoting Japanese source/doc text — paraphrase such references in English instead.

## Workflow
- When using high-cost models (e.g., Fable, Opus), restrict their usage to planning, orchestration, and high-difficulty implementation tasks. For all other tasks, utilize subagents.

## Running
```sh
npm install
npm run dev        # Development server
npm run build      # Production build
npm run test:unit  # Vitest unit tests
npm run test:e2e   # Playwright E2E (run `npm run build` first)
```

E2E tests run against `npm run preview` (port 4173), which serves `dist/`, not the dev server.
Without a fresh build they fail or test old code.
