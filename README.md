# StencilDesigner3

A browser-based 2D CAD editor for screen-printing plate (screen mask) design.
It runs entirely in the browser; there is no backend.

> **Live demo:** [https://toshihiroiguchi.github.io/StencilDesigner3/](https://toshihiroiguchi.github.io/StencilDesigner3/)

**To run it on your own Windows PC with only Python, see
[Quick Start on Windows](#quick-start-on-windows-python-only).**

---

## Table of Contents

- [Quick Start on Windows (Python only)](#quick-start-on-windows-python-only)
  - [1. Check Python](#1-check-python)
  - [2. Download the release zip](#2-download-the-release-zip)
  - [3. Extract the zip](#3-extract-the-zip)
  - [4. Start the app](#4-start-the-app)
  - [Options](#options)
  - [Your data and backups](#your-data-and-backups)
  - [Updating to a new release](#updating-to-a-new-release)
  - [Troubleshooting](#troubleshooting)
  - [Sharing on the LAN](#sharing-on-the-lan)
  - [macOS and Linux](#macos-and-linux)
- [Features](#features)
- [Usage Guide](#usage-guide)
  - [Drawing Tools](#drawing-tools)
  - [Annotations and Dimensions](#annotations-and-dimensions)
  - [Edit Operations](#edit-operations)
  - [Boolean Operations](#boolean-operations)
  - [Document Management & File I/O](#document-management--file-io)
  - [Design Rule Check (DRC)](#design-rule-check-drc)
  - [View Controls](#view-controls)
  - [Keyboard Shortcuts](#keyboard-shortcuts)
- [For Developers (Node.js)](#for-developers-nodejs)
- [Architecture](#architecture)
- [Tech Stack](#tech-stack)
- [Contributing](#contributing)
- [License](#license)

---

## Quick Start on Windows (Python only)

You need **Windows, Python 3.7 or later, and a modern browser** (Chrome, Edge, or Firefox
110+). You do **not** need Node.js, a compiler, Git, or `pip install`. The release zip
already contains the built app, including the WebAssembly module used for DWG import.

An internet connection is needed to download Python and the zip. After that the app works
offline (the page's web font is replaced by a Windows system font).

### 1. Check Python

Open PowerShell (press the Windows key, type `powershell`, press Enter) and run:

```powershell
python --version
```

If it prints a version such as `Python 3.12.10`, continue with step 2. If not, try:

```powershell
py --version
```

If that works, type `py` wherever this guide says `python`.

If neither works (an error is shown, or the **Microsoft Store** opens):

1. Install Python from <https://www.python.org/downloads/windows/>.
   If the installer shows **Add python.exe to PATH**, tick it.
2. Close PowerShell, open it again, and repeat the check.
3. If the Store still opens, go to *Settings > Apps > Advanced app settings > App execution
   aliases* and turn off the `python.exe` and `python3.exe` aliases.

### 2. Download the release zip

1. Open the [latest release page](https://github.com/ToshihiroIguchi/StencilDesigner3/releases/latest).
2. Under **Assets** (click to expand it if necessary), download
   **`stencildesigner3-dist-v<version>.zip`**.

> **Download that file only.** *Source code (zip)* and *Source code (tar.gz)* in the same
> list, and the green **Code > Download ZIP** button on the repository page, contain only
> the source code. The app **cannot** be started from them.

### 3. Extract the zip

Right-click the downloaded zip, choose **Extract All...**, and extract it to a folder of
your choice (for example `Documents\StencilDesigner3`).

> Do not just double-click the zip and run files from inside it. It must be extracted.

The extracted folder looks like this:

```
dist\                      the built app (do not edit)
serve.py                   the local web server
start.bat                  optional double-click launcher
README.md                  this guide
LICENSE
THIRD-PARTY-LICENSES.md
```

`start.bat` and `README.md` are included only in releases newer than v1.1.2.

### 4. Start the app

**Method A: PowerShell**

1. In File Explorer, open the extracted folder (the one that contains `serve.py`).
2. Click the address bar, type `powershell`, and press Enter.
3. Run:

   ```powershell
   python serve.py
   ```

**Method B: double-click `start.bat`**

It finds Python (`py` first, then `python`) and runs `serve.py`. Because the file was
downloaded from the internet, Windows may show a warning:

- *Windows protected your PC*: click **More info**, then **Run anyway**.
- *Open File - Security Warning*: click **Run**.

To avoid the warning, before extracting, right-click the zip, open **Properties**, tick
**Unblock**, and click **OK**.

**Result**

Your default browser opens **<http://127.0.0.1:8600/>**. The server window shows:

```
Serving C:\...\dist
Open http://127.0.0.1:8600/  (Ctrl+C to stop)
```

Request log lines that appear afterwards are normal.

- **Keep this window open** while you use the app. It is the server.
- **To stop:** press `Ctrl + C` in the window, or close it. (With `start.bat`, if asked
  *Terminate batch job (Y/N)?*, answer `Y`.)
- **To start again:** repeat this step. Nothing else is needed.

Do not open `dist\index.html` by double-clicking it. The page does not work as a local
file; it must be served by `serve.py`.

### Options

```powershell
python serve.py --port 8700        # use another port
python serve.py --no-browser       # do not open the browser
python serve.py --host 0.0.0.0     # allow other devices on the network
python serve.py --help             # list all options
```

`start.bat` accepts the same options, for example `.\start.bat --port 8700`.

### Your data and backups

Drawings and settings are **saved in the browser** (IndexedDB), not in the extracted folder.
The browser keeps them separately for each address. Therefore:

- Always use the **same browser and the same address**. `http://127.0.0.1:8600/`,
  `http://localhost:8600/`, and `http://127.0.0.1:8700/` each have their own data.
  If your drawings seem to have disappeared, check the address and the browser.
- Private / InPrivate windows do not keep data after they are closed.
- Deleting or replacing the app folder does **not** delete your drawings. Clearing the
  browser's site data **does**.
- **Back up important drawings** as files: choose *File > Open Document...* and use the
  **Download** button to save a `.sd3` file. Load it with *File > Open from Disk...*.

### Updating to a new release

1. Back up important drawings (see above).
2. Stop the running server.
3. Download the new zip and extract it into a **new** folder.
4. Start it from the new folder, using the same port and browser. Your drawings are still there.

### Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `python` is not recognized, or the Microsoft Store opens | See [1. Check Python](#1-check-python). |
| `can't open file ... serve.py` | PowerShell is in the wrong folder. Open it from the folder that contains `serve.py` (step 4). |
| `Error: ... does not contain index.html` | You downloaded the source code, or the zip was not fully extracted. Repeat steps 2 and 3. |
| `Error: cannot listen on 127.0.0.1:8600` | The port is in use (often another StencilDesigner3 server window: close it) or reserved by Windows (Hyper-V / WSL). List reserved ranges with `netsh interface ipv4 show excludedportrange protocol=tcp`, or use `--port 8700`. A different port has separate data (see above). |
| The browser says the site cannot be reached | The server window was closed or stopped. Start it again. |
| The app stops responding and the server window title starts with *Select* | Clicking inside a classic console window pauses it. Click that window and press `Esc`. |
| Blank page, or the old version appears after an update | Make sure no older server is still running, then press `Ctrl + F5` in the browser. |
| The browser does not open automatically | Open <http://127.0.0.1:8600/> yourself. |

### Sharing on the LAN

Other devices on the same network (PCs, tablets, phones) can open the app.

1. Start the server on all interfaces:

   ```powershell
   python serve.py --host 0.0.0.0 --no-browser
   ```

2. Find this PC's address with `ipconfig` (look for *IPv4 Address*, for example `192.168.1.20`).
3. On the other device, open **http://192.168.1.20:8600/** (use your own address and port).
   On this PC, keep using <http://127.0.0.1:8600/>.

Notes:

- **Firewall:** Windows may ask whether Python may accept network connections. Allow it for
  **Private networks** only.
- **No encryption or login:** the server uses plain HTTP and serves read-only files to anyone
  who can reach the port. Use it only on a trusted network, and never expose it to the
  internet (no router port forwarding). Press `Ctrl + C` when you are done.
- **Data stays per device:** each browser saves its own drawings. Move a drawing with a
  `.sd3` file (or export DXF / PDF).

### macOS and Linux

The same release zip works. Extract it and run `python3 serve.py` in the extracted folder.
On Linux, open the port if you share the app and a firewall is active
(for example `sudo ufw allow 8600/tcp`).

---

## Features

| Category | Details |
|---|---|
| **Drawing** | Rectangle (Box), Circle (polygon approximation), free Polygon, Fillet tool, Text tool (solid Noto Sans JP font converted to aperture polygons via opentype.js), Slice tool (cut polygons along a straight line) |
| **Editing** | Move, Duplicate / Array dialog (nx × ny grid with pitch), Clipboard operations (Cut, Copy, Paste, Duplicate), Delete |
| **Annotations / Dimensions** | Interactive linear dimensions (horizontal & vertical with smart anchors tracking geometry), Centerlines between parallel edges, Leader arrows, Text notes (exported to DXF as MTEXT), Distance measurement tool |
| **Boolean ops** | Union (merge), Difference (subtract) via Clipper-lib |
| **DXF I/O** | Import LWPOLYLINE / LINE entities from DXF; export all shapes as LWPOLYLINE (circular runs such as circles, fillets and imported arcs are written as bulge arcs, detected within a 2 µm tolerance; other edges stay straight) and text notes as MTEXT |
| **DWG import** | Import DWG drawings (LINE / LWPOLYLINE / POLYLINE / ARC / CIRCLE / ELLIPSE / SPLINE, plus INSERT / MINSERT block expansion) via the bundled GNU LibreDWG (WebAssembly), decoded off the main thread in a Web Worker |
| **PDF export** | Vector A4 / A3 review drawing (standard scale, aperture fills, title block, dimensions, notes, Japanese font embedding via Noto Sans JP) and 1:1 artwork |
| **DRC** | Minimum aperture check (narrowest opening width), minimum spacing check (emulsion width between and within shapes), overlap detection, minimum aperture area, minimum corner angle |
| **Properties** | Numeric X / Y position and W / H size editing in the right panel |
| **Grid & Snapping** | Adaptive major grid + 1/5 sub-grid; smart proximity corner-to-corner snapping, vertex/edge/center/midpoint snap, temporary reference point (G / O) |
| **Rulers** | Horizontal and vertical rulers with major and minor tick marks |
| **Document management** | Multi-document manager (IndexedDB docStore), document renaming, storage usage tracking, local `.sd3` file save & open |
| **History** | 50-level undo / redo |
| **Persistence** | Auto-save to IndexedDB (survives page refresh) |
| **Theme & Units** | Dark / Light mode toggle; switchable display units (mm / µm) |
| **Coordinate system** | Integer µm (micrometers) throughout; no floating-point geometry |

---

## Usage Guide

### Drawing Tools

Select tools from the **left toolbar** or press the keyboard shortcut.

#### Select (V)
- **Click** a shape to select it.
- **Drag** on empty canvas to rubber-band-select multiple shapes.
- **Drag** a selected shape to move it.
- With a shape selected, the **right panel** shows X / Y / W / H inputs for precise positioning.

#### Rectangle (R)
- **Drag** from one corner to the opposite corner, and release to commit the rectangle.
- A single **click** places a rectangle of the size set in the right panel.

#### Circle (C)
- **Click** to set the center, **drag** to set the radius.
- Circles are stored as polygons whose number of sides grows with the radius (standard CAD approximation).

#### Polygon (P)
- **Click** to add vertices one by one.
- Hover near the first vertex to see the close-snap highlight (white ring).
- **Enter** or **click the first vertex** to close and commit the polygon.
- **Backspace** removes the last placed vertex.
- **Esc** cancels the current polygon.

#### Text (T)
- Switch to the Text tool or press `T`.
- Configure the text size (cap-height in mm) and letter spacing in the right panel.
- Click the canvas to open an in-place text entry box.
- Press **Enter** to convert the text into aperture polygons using the bundled solid *Noto Sans JP* font (Latin, kana and JIS X 0208 kanji; characters without a glyph are rejected with a message), or **Esc** to cancel.

#### Fillet (F)
- Select a polygon, then switch to the Fillet tool.
- The right panel shows the fillet radius input (`R`, in µm).
- **Click** a vertex to apply the fillet to that corner.
- **Apply to all corners** button rounds every eligible corner at once.
- Use **mouse wheel** while hovering a vertex to adjust the radius in real time.
- Vertices are color-coded: green = applicable, yellow = skippable (too small), red = invalid (would cross edges).

#### Slice / Cut (K)
- Switch to the Slice tool or press `K`.
- **Click and drag** a cutting line across any shapes you want to split.
- Hold **Shift** while dragging to constrain the cutting angle in 15° increments.
- Release the mouse button to split the intersected polygons along the line.

### Annotations and Dimensions

#### Measure (M)
- Click the first point on the canvas, then move the mouse to measure the distance, $\Delta X$, and $\Delta Y$ to the second point in real time.
- Click again to fix the measurement. A third click starts a new one.
- Hold **Shift** to snap to 45° angle increments.
- Press **Esc** to clear the measurement.

#### Dimension (D)
- Click the first anchor point (snaps to vertex, midpoint, or edge).
- Click the second anchor point (hold **Shift** for 45° angle constraint).
- Move the mouse and click to place the dimension line offset (horizontal or vertical).
- Dimensions feature **smart anchors**: when connected to polygon vertices or edges, dimensions dynamically track the shape as it is moved or edited.

#### Centerline (L)
- Click the first edge of a shape.
- Click a second, parallel edge.
- A dashed centerline is generated midway between the two edges.

#### Arrow (A)
- Click and drag from the start point to the tip of the arrow.
- Hold **Shift** for 45° angle constraint.
- Creates an associative leader arrow line.

#### Note / Annotation (N)
- Click on the canvas to place a text note.
- Enter your note text (supports multi-line with Shift+Enter).
- Notes are displayed on the canvas, included in PDF exports, and exported to DXF as `MTEXT` entities.

### Edit Operations

#### Delete (Del)
Select one or more shapes, then press `Del` / `Backspace`, or click **Delete** in the toolbar.

#### Copy & Array Duplicate
- Click **Copy** in the toolbar or press `Ctrl+D` to open the duplicate dialog.
- Specify copies ($n_x \times n_y$) and pitch ($P_x, P_y$) in µm to replicate selected shapes across a rectangular grid.

#### Clipboard Operations
- **Select All:** `Ctrl+A`
- **Copy:** `Ctrl+C` copies selected shapes to the internal clipboard.
- **Cut:** `Ctrl+X` copies and deletes selected shapes.
- **Paste:** `Ctrl+V` pastes shapes with a slight offset.

### Boolean Operations

#### Union
Select **2 or more** shapes and click **Union**. All selected shapes are merged into a single polygon.

#### Difference
1. Click **Diff** in the toolbar.
2. Click the **BASE** shape (the one to keep).
3. Click the **CUT** shape (the one to subtract from BASE).
4. The CUT shape is removed from the BASE, leaving a hole.
5. Press **Esc** at any point to cancel.

### Document Management & File I/O

Import and export actions live in the **File** menu in the header. You can also **drag and drop** a `.dxf`, `.dwg`, or `.sd3` file onto the canvas.

#### Document Management
- **New Document:** Creates a blank document in the local workspace.
- **Open Document…:** Opens the document manager modal listing all local documents stored in IndexedDB, with storage space usage and per-document delete/rename options.
- **Open from Disk…:** Loads a previously saved `.sd3` or `.json` file from local disk.
- **Document Renaming:** Click the document name label in the header to rename the active document.

#### Importing CAD Drawings
A DXF or DWG import opens in a **new document** named after the file, so the current drawing is left untouched. If the current document is empty, it is used instead.

**Hidden objects:** objects set invisible in the drawing, such as the inactive states of dynamic blocks, are not imported. Check **Also import hidden objects** in the import dialog to include them. (Hidden or frozen layers are imported as hidden layers.)

**Reference lines:** lines that do not close into a shape, and outlines too degenerate to become one, can be imported as reference lines (on by default in the import dialog). They are displayed and can be snapped to, but are not exported to DXF (the PDF review drawing can include them), not checked by the DRC, and cannot be edited. Use the **Reference Lines** panel to hide or remove them.

#### Import DXF
Choose **Import DXF…** from the File menu (or drop a `.dxf` file).
Supported entities: `LINE`, `LWPOLYLINE`, `POLYLINE`, `ARC`, `CIRCLE`, `ELLIPSE`, `SPLINE` and `INSERT` block references become shapes or lines; closed polylines and line loops are converted to polygons. `TEXT` and `MTEXT` become text notes. `SOLID` outlines and `DIMENSION` drawings are imported as reference lines (dimension values as text notes). Other entities, such as `HATCH` and `LEADER`, are not imported from DXF.

#### Import DWG
Choose **Import DWG…** from the File menu (or drop a `.dwg` file). DWG files are decoded by the bundled GNU LibreDWG (WebAssembly) in a Web Worker, so the UI stays responsive on large drawings. Supported entities: `LINE`, `LWPOLYLINE`, `POLYLINE` (2D / 3D), `ARC`, `CIRCLE`, `ELLIPSE`, `SPLINE`, and `INSERT` / `MINSERT` block references (recursively expanded). `TEXT`, `MTEXT` and block attributes become text notes. `HATCH` boundaries, `SOLID`, `TRACE`, `LEADER` and `DIMENSION` drawings are imported as reference lines only, never as shapes (dimension values as text notes). Unsupported entity types, missing blocks and over-nested blocks are skipped and reported. All geometry is converted to integer-µm polygons through the same pipeline as DXF.

#### Export DXF
Choose **Export DXF** from the File menu to download shapes as `LWPOLYLINE` entities (circular runs such as circles, fillets and imported arcs are written as bulge arcs, detected within a 2 µm tolerance; all other edges stay straight) and notes as `MTEXT` entities on their corresponding layers. The file uses the AutoCAD 2007 format (`AC1021`, UTF-8). (DWG export is not supported.)

#### Export as PDF
Choose **Export as PDF…** from the File menu and pick the output and paper size (A4 or A3). The page orientation is automatic, and the dialog remembers the last choices.

**Review drawing** (colour or monochrome):
- Uses the largest standard scale (1-2-5 series, such as 10:1 or 1:2) that fits the page.
- Tints the shapes on aperture layers, leaving holes white; other layers are drawn as outlines with their line types.
- Darkens colours that would be hard to read on white paper. The monochrome output prints in black with grey aperture fills.
- Includes linear dimensions, centerlines, arrows, and multi-line notes. Dimension labels that would cover each other are moved apart.
- Includes a title block (drawing name, scale, unit, aperture count and overall aperture size, date), a layer legend (`[A]` marks aperture layers) and a scale bar.
- Optionally includes reference lines, in grey.
- Dynamically loads and embeds Japanese font support (*Noto Sans JP*) when the drawing name, notes or layer names contain Japanese characters.

**1:1 artwork:**
- Draws only the shapes on visible aperture layers, in solid black at actual size, centred on one page with a 5 mm margin. Drawings that do not fit are not exported.
- Optionally negative (white apertures on black) and mirrored.
- Print at actual size (100%) and measure the output: the accuracy depends on the printer.

Hidden layers are not included.

### Design Rule Check (DRC)

The DRC panel is always visible in the **right panel**. DRC runs automatically every time the canvas re-renders.

| Parameter | Default | Description |
|---|---|---|
| **Min aperture** | 30 µm | Minimum width of the opening within a single shape. Catches thin arms in L-shapes that a bounding-box check would miss. |
| **Min spacing** | 30 µm | Minimum width of emulsion: the edge-to-edge distance between any two shapes, and emulsion enclosed by one shape (a notch in its outline or a hole in the opening). |
| **Min area** | 0 (off) | Minimum aperture area (holes subtracted), entered in the display unit squared (mm² or µm²). `0` disables the check. |
| **Min corner angle** | 0 (off) | Minimum interior angle of the opening at each corner, in degrees. `0` disables the check. |

- **Error** (red dashed outline): aperture too small.
- **Warning** (yellow): emulsion narrower than the min spacing threshold, or shapes that overlap. Overlapping openings merge on the screen, but leave doubled outlines in the DXF: union them.
- **Warning** (yellow) is also raised for apertures smaller than the min area and for corners of the opening sharper than the min corner angle.
- Width checks measure acute wedges of the outline down to their flat tip, but ignore the few-µm steps where two edges run apart (as left by merged font contours).
- Findings are limited per category to keep the list readable: aperture 10, spacing / overlap between shapes 20, emulsion within a shape 10, area 10, corners 10.
- Click an error in the DRC list to pan the view to the violation location.
- Settings are persisted to IndexedDB and survive page refresh.

### View Controls

| Action | Method |
|---|---|
| **Pan** | Middle-mouse drag, or hold `Space` + left-drag |
| **Zoom in / out** | Mouse wheel, or `+` / `-` keys, or footer `+` / `−` buttons |
| **Zoom presets** | Click the **Zoom** label in the footer to select 5, 10, 50, 100, 500 px/mm, or Fit |
| **Fit to content** | Click **Fit** in header, or press `Home` |
| **Reset zoom** | Press `0` key |
| **Toggle grid snap** | Click **Snap** in header, or press `S` / `F9`. Snap is always on when a document is opened |
| **Toggle units** | Click the **Unit** label in footer to switch between `mm` and `µm` |
| **Temporary reference point** | Press `G` to set a reference point at the cursor; press `O` to clear (displays $\Delta X, \Delta Y$ in footer) |
| **Toggle theme** | Click **Theme** in header |
| **Undo** | `Ctrl+Z` (50 levels) |
| **Redo** | `Ctrl+Y` or `Ctrl+Shift+Z` |
| **Reset document** | Click **Reset** in header (confirmation required) |
| **Help** | Click **Help** in header, or press `?` |

### Keyboard Shortcuts

| Key | Action |
|---|---|
| `V` | Select tool |
| `R` | Box / Rectangle tool |
| `C` | Circle tool |
| `P` | Polygon tool |
| `F` | Fillet tool |
| `T` | Text tool |
| `K` | Slice / Cut tool |
| `M` | Measure tool |
| `D` | Dimension tool |
| `L` | Centerline tool |
| `A` | Arrow tool |
| `N` | Note / Annotation tool |
| `Del` / `Backspace` | Delete selected shapes |
| `Ctrl+A` | Select all shapes |
| `Ctrl+C` | Copy selection to clipboard |
| `Ctrl+X` | Cut selection to clipboard |
| `Ctrl+V` | Paste clipboard selection |
| `Ctrl+D` | Array duplicate dialog |
| `Ctrl+Z` | Undo |
| `Ctrl+Y` / `Ctrl+Shift+Z` | Redo |
| `S` / `F9` | Toggle snap on / off |
| `G` / `O` | Set / clear temporary reference point |
| `Home` | Fit all shapes in view |
| `+` / `-` | Zoom in / out |
| `0` | Reset zoom |
| `Esc` | Cancel current operation, deselect, clear temporary reference point |
| `Enter` | Commit polygon or text placement |
| `?` | Show keyboard shortcuts help modal |

---

## For Developers (Node.js)

### Requirements

| Tool | Version |
|---|---|
| [Node.js](https://nodejs.org/) | 22.13 or later (24.x recommended, used by CI) |
| npm | 9.x or later (bundled with Node.js) |
| Modern browser | Chrome 110+, Firefox 110+, Edge 110+ |
| [Python](https://www.python.org/) | 3.7 or later (only for `serve.py` and its E2E tests) |

> **Note:** Node.js / npm are only needed to develop and build the app. To just use it, follow the
> [Quick Start](#quick-start-on-windows-python-only).

### Installation

#### 1. Clone the repository

```bash
git clone https://github.com/ToshihiroIguchi/StencilDesigner3.git
cd StencilDesigner3
```

If you do not have Git, you can also download the ZIP from the GitHub repository page:
`Code → Download ZIP`, then extract and open a terminal in the extracted folder.

#### 2. Install dependencies

```bash
npm install
```

This downloads all runtime and development dependencies listed in `package.json` into the `node_modules/` directory. An internet connection is required for the first run.

Expected output (abbreviated):

```
added 312 packages, and audited 313 packages in 12s
found 0 vulnerabilities
```

### Starting the App

#### Development server (recommended for daily use)

```bash
npm run dev
```

Vite starts a hot-reloading development server. Open the URL shown in the terminal (typically **http://localhost:5173**) in your browser.

```
  VITE v8.x.x  ready in 300 ms

  ➜  Local:   http://localhost:5173/
  ➜  Network: use --host to expose
```

- Edits to source files are reflected in the browser instantly (Hot Module Replacement).
- The server stays running until you press `Ctrl + C`.

#### Preview server (test the production build locally)

If you want to run the optimized production build locally before deploying:

```bash
npm run build      # Build first (outputs to dist/)
npm run preview    # Serve the built files
```

Open **http://localhost:4173** in your browser.

#### Serving your own build with Python

```bash
npm run build
python serve.py
```

Use `serve.py` rather than `python -m http.server`: on some Windows machines the registry
maps `.js` to `text/plain`, which leaves a blank page.

### Build for Production

```bash
npm run build
```

Output is written to the `dist/` directory. The contents of `dist/` are self-contained static files (HTML, JS, CSS, assets) that can be deployed to any static hosting service (GitHub Pages, Netlify, Vercel, S3, nginx, etc.).

#### Build with a custom base path (e.g., GitHub Pages sub-directory)

```bash
VITE_BASE=/StencilDesigner3/ npm run build
```

This is used by the included GitHub Actions workflow (`.github/workflows/deploy.yml`) to deploy to `https://<username>.github.io/StencilDesigner3/`.

### Running Tests

#### Unit tests (Vitest)

```bash
npm run test:unit
```

Runs the fast, headless unit tests covering geometry, normalization, DRC, layers, DXF / DWG I/O, PDF export, state history, and tools.

To measure code coverage (the report is written to `coverage/`):

```bash
npm run test:unit -- --coverage
```

To run in watch mode (re-runs on file change):

```bash
npm run test:unit:watch
```

#### End-to-end tests (Playwright)

E2E tests launch a real browser and exercise the full application UI. They require the production build to be available.

```bash
npm run build           # Build the app first
npm run test:e2e        # Run Playwright tests (Chromium + Firefox)
```

On the first run, Playwright will prompt you to install browser binaries:

```bash
npx playwright install --with-deps
```

HTML test reports are written to `playwright-report/`. Open `playwright-report/index.html` in a browser to view results.

#### Run all tests

```bash
npm test
```

This runs unit tests followed by E2E tests.

### Releasing (maintainers)

Releases are built and published by GitHub Actions (`.github/workflows/release.yml`). Each release
carries `stencildesigner3-dist-<version>.zip`, which contains `dist/`, `serve.py`, `start.bat`,
`README.md`, `LICENSE` and `THIRD-PARTY-LICENSES.md`.

**Before releasing**, set the new version in `package.json` and merge that change into `main`:

```bash
npm version 1.2.0 --no-git-tag-version
```

The workflow stops if the release version differs from the one in `package.json`.

**Option A - from the GitHub UI (recommended).** Open *Actions > Release (built dist) > Run workflow*,
choose the branch (normally `main`) and enter a version such as `1.2.0`. The workflow validates the
version, runs the unit tests, builds the app, smoke-tests the zip with `serve.py`, then creates the tag
and the release. If any step fails, nothing is tagged or published. Tick **Delete all older releases**
to keep only the newest release. Tick **dry run** to check the workflow itself: it tests, builds and
smoke-tests the zip, but creates no tag or release and deletes nothing. A dry run accepts a version
that has already been released, so it can be run at any time with the current `package.json` version.

**Option B - from the command line.** Merge to `main`, then tag and push:

```bash
git checkout main && git pull
git tag v1.2.0
git push origin v1.2.0
```

Pushing the tag starts the same workflow. To remove an old release and its tag:
`gh release delete v1.1.0 --cleanup-tag --yes`.

---

## Architecture

```
src/
├── types.ts              — Point, Ring, Polygon, AppState, Command, Dimension, Annotation
├── types/                — Type declarations for untyped libraries
├── config.ts             — Application branding and file-naming configuration
├── normalize/            — Polygon cleanup (dedup, collinear removal, winding order)
├── core/
│   ├── geometry.ts       — Shape factories, snap, distance, DRC geometry helpers
│   ├── round-outline.ts  — Curved parts of an outline, for DRC width measurement
│   ├── selection.ts      — Hit testing and snap point resolution
│   ├── transform.ts      — Move / resize / copy / delete / array operations
│   ├── boolean.ts        — Union / difference via Clipper-lib
│   ├── fillet.ts         — Arc interpolation and fillet geometry
│   ├── cut.ts            — Slice/cut polygon splitting along lines
│   ├── drc.ts            — Design rule checks (aperture, spacing, overlap, min area, min corner angle)
│   ├── snap.ts           — Proximity smart snapping core
│   ├── anchor-from-snap.ts — Associative dimension anchor resolution from snaps
│   ├── dimension-resolve.ts — Runtime anchor tracking for dynamic dimensions
│   ├── centerline-geometry.ts — Midline calculation between parallel edges
│   ├── curve-approx.ts   — Arc / bulge / spline approximation shared by DXF and DWG import
│   ├── lineweight.ts     — Standard DXF / DWG lineweight table and mapping
│   ├── font-loader.ts    — Lazy OpenType font loader (Noto Sans JP)
│   ├── text-to-polygon.ts — Glyphs to aperture polygon conversion
│   ├── format.ts         — Coordinate and unit formatting (mm / µm)
│   └── vertex.ts         — Persistent vertex identity management
├── state/
│   ├── commands.ts       — Command implementations (AddShape, Delete, Move, Resize, Cut, …)
│   ├── history.ts        — Undo / redo stack (max 50)
│   ├── autosave.ts       — Application preferences persistence via localforage
│   └── docStore.ts       — Multi-document IndexedDB persistence and auto-save
├── canvas/
│   └── renderer.ts       — Canvas 2D rendering (grid, rulers, shapes, dimensions, DRC markers)
├── tools/
│   ├── base.ts           — BaseTool abstract class and ToolContext
│   ├── select.ts         — Selection, move, rubber-band, proximity guide lines
│   ├── rect.ts           — Rectangle / box drawing and numeric placement
│   ├── circle.ts         — Circle drawing and numeric placement
│   ├── polygon.ts        — Free polygon drawing
│   ├── fillet.ts         — Fillet tool with vertex-click and radius adjustment
│   ├── text.ts           — Text-to-polygon placement tool
│   ├── cut.ts            — Slice / cut tool for splitting shapes with a line
│   ├── measure.ts        — Interactive two-point measurement tool
│   ├── dimension.ts      — Associative linear dimension tool (H / V)
│   ├── centerline.ts     — Centerline tool between parallel edges
│   ├── arrow.ts          — Leader arrow drawing tool
│   ├── annotation.ts     — Text note annotation tool
│   └── textarea-overlay.ts — Floating in-place text entry overlay helper
├── dxf/
│   ├── importer.ts       — DXF text → Polygon[] pipeline
│   ├── exporter.ts       — Polygon[] → DXF LWPOLYLINE / MTEXT text
│   ├── aci.ts            — AutoCAD Color Index (ACI) lookup table
│   ├── encoding.ts       — DXF text decoding (UTF-8 / legacy code pages)
│   ├── arc-fit.ts        — Export-time circular arc detection (LWPOLYLINE bulges)
│   ├── endpoint-index.ts — Nearest free line end search for chaining
│   ├── layer-table.ts    — Minimal DXF LAYER table reader
│   └── mtext.ts          — MTEXT / TEXT content decoding
├── dwg/
│   ├── libredwg.ts       — Lazy WASM loader for GNU LibreDWG
│   ├── importer.ts       — DWG database → Polygon[] conversion
│   ├── blocks.ts         — Affine transforms and INSERT block expansion
│   └── worker.ts         — Off-main-thread DWG decoding (Web Worker)
├── pdf/
│   └── exporter.ts       — Vector PDF generation via jsPDF with font embedding
├── ui/
│   ├── app.ts            — Main App class wiring tools, state, and UI
│   ├── fileManager.ts    — Document manager modal controller
│   ├── layerPanel.ts     — Layer management UI (visibility, locking, colors)
│   ├── menus.ts          — Dropdown menus (File, Zoom presets)
│   ├── modals.ts         — Generic dialogs (alerts, prompts, confirm)
│   ├── panelBindings.ts  — Two-way bindings for right-side properties panel
│   └── rightPanel.ts     — Dynamic right panel section visibility
└── main.ts               — Entry point
```

**Key design decisions:**

- **Integer µm coordinates everywhere.** All `Point` values are integers in micrometers. Floating-point only appears transiently during mouse-to-world conversion (`Math.round` is applied immediately).
- **Command pattern.** Every user edit is a `Command { do, undo }`. View changes (zoom, pan) are not commands and are not undoable.
- **`normalize()` after every edit.** Ensures polygons always have a CCW outer ring, no duplicates, and no collinear points.

---

## Tech Stack

| Role | Library / Tool |
|---|---|
| Build tool | [Vite](https://vitejs.dev/) 8.x |
| Language | [TypeScript](https://www.typescriptlang.org/) 7.x (strict mode) |
| Rendering | HTML5 Canvas 2D |
| Boolean geometry | [Clipper-lib](https://github.com/junmer/clipper-lib) 6.x |
| DXF import | [dxf-parser](https://github.com/gdsestimating/dxf-parser) 1.x |
| DXF export | Custom LWPOLYLINE / MTEXT writer |
| DWG import | [GNU LibreDWG](https://www.gnu.org/software/libredwg/) via [@mlightcad/libredwg-web](https://github.com/mlightcad/libredwg-web) (WebAssembly) |
| PDF export | [jsPDF](https://github.com/parallax/jsPDF) 4.x with Noto Sans JP font embedding |
| Font & glyphs | [opentype.js](https://opentype.js.org/) 2.x (*Noto Sans JP*) |
| Persistence | [localforage](https://localforage.github.io/localForage/) 1.x (IndexedDB) |
| Unit tests | [Vitest](https://vitest.dev/) 5.x |
| E2E tests | [Playwright](https://playwright.dev/) 1.x |
| CI / CD | GitHub Actions (unit tests, E2E tests, GitHub Pages deploy) |

---

## Contributing

1. Fork the repository and create a feature branch.
2. Make your changes — keep all coordinates as integers in µm, call `normalize()` after any geometric edit, and avoid `any` types.
3. Run `npm run test:unit` and confirm all tests pass.
4. Open a pull request with a clear description of the change.

---

## License

Copyright (c) 2026 Toshihiro Iguchi

StencilDesigner3 is licensed under the **GNU General Public License v3.0 or later
(GPL-3.0-or-later)**. See the [`LICENSE`](./LICENSE) file for the full text.

This project bundles [GNU LibreDWG](https://www.gnu.org/software/libredwg/) (via
[`@mlightcad/libredwg-web`](https://github.com/mlightcad/libredwg-web)) to read
DWG files. LibreDWG is distributed under the GPL-3.0, and shipping it as part of
the served application makes the combined work subject to the GPL. The project was
previously distributed under the MIT License; releases that include the DWG import
feature are distributed under GPL-3.0-or-later.

The complete corresponding source for the distributed application is this
repository. The corresponding source for the bundled third-party components is
listed, with upstream links, in [`THIRD-PARTY-LICENSES.md`](./THIRD-PARTY-LICENSES.md).
