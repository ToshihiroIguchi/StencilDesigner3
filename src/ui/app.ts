import type { AppState, Layer, Point, Selection, ToolType, Polygon } from '../types';
import { createDefaultState, canvasToWorld, newId } from '../types';
import { History } from '../state/history';
import { CanvasRenderer } from '../canvas/renderer';
import { SelectTool } from '../tools/select';
import { RectTool } from '../tools/rect';
import { CircleTool } from '../tools/circle';
import { FilletTool } from '../tools/fillet';
import { PolygonTool } from '../tools/polygon';
import { MeasureTool } from '../tools/measure';
import { DimensionTool } from '../tools/dimension';
import { CenterlineTool } from '../tools/centerline';
import { ArrowTool } from '../tools/arrow';
import { TextTool } from '../tools/text';
import { AnnotationTool } from '../tools/annotation';
import { CutTool } from '../tools/cut';
import { hitTest, hitTestAnnotation } from '../core/selection';
import { findSnap, type SnapResult, findSelectionSnap, type SelectionSnapResult, type ReferenceSnapSource } from '../core/snap';
import {
  DeleteCommand, UnionCommand, DifferenceCommand,
  DuplicateCommand, MoveCommand,
  PasteCommand,
  ImportBatchCommand,
  RemoveReferencesCommand,
} from '../state/commands';
import { loadPrefs, savePrefs } from '../state/autosave';
import {
  listDocs, loadDocWithStats, NewerSchemaError, saveDoc, createDoc, deleteDoc, renameDoc,
  getCurrentDocId, setCurrentDocId,
  migrateLegacyKey, uniqueUntitledName, uniqueDocName, markDirty, getIsDirty, startDocAutosave, setAutosavePaused,
} from '../state/docStore';
import { importDxf, rechainImport, DEFAULT_GAP_TOLERANCE_UM, type ImportResult, normalizeKeepingOutlines, type OpenPath } from '../dxf/importer';
import { decodeDxf } from '../dxf/encoding';
import { DwgWorkerClient } from '../dwg/client';
import type { DwgImport } from '../dwg/protocol';
import { downloadDxf } from '../dxf/exporter';
import { config } from '../config';
import { polygonBbox, subGridSize, clonePolygon, translatePolygon } from '../core/geometry';
import { resolveDimension } from '../core/dimension-resolve';
import { runDrc, DEFAULT_DRC_CONFIG, type DrcConfig } from '../core/drc';
import type { DrcError } from '../types';
import { UnitConverter } from '../core/format';
import { dedupePoints, hiddenLayerNames, referenceBbox, referenceIndex, visibleReferences } from '../core/reference';
import {
  showMessageModal as showMessageModalImpl,
  showDuplicateModal as showDuplicateModalImpl,
  showPdfModal,
  type MessageModalOptions,
} from './modals';
import {
  showFileManager as showFileManagerImpl,
  importProjectFile as importProjectFileImpl,
} from './fileManager';
import {
  renderLayerPanel as renderLayerPanelImpl,
  addLayer as addLayerImpl,
  moveSelectedToActiveLayer as moveSelectedToActiveLayerImpl,
  type LayerPanelDeps,
} from './layerPanel';
import {
  updateFooter as updateFooterImpl,
  updateRightPanel as updateRightPanelImpl,
  updateUnitUI as updateUnitUIImpl,
} from './rightPanel';
import { toggleZoomMenu, closeZoomMenu, toggleFileMenu, closeFileMenu } from './menus';
import { bindPanelInputs } from './panelBindings';
import { watchOtherTabs } from './tabGuard';

type AnyTool = SelectTool | RectTool | CircleTool | FilletTool | PolygonTool | MeasureTool | DimensionTool | CenterlineTool | ArrowTool | TextTool | AnnotationTool | CutTool;

function computeNiceGridSize(zoom: number): number {
  const targetPx = 60;
  const exp = Math.floor(Math.log10(targetPx / zoom));
  const base = Math.pow(10, exp);
  for (const n of [1, 2, 5, 10]) {
    const s = n * base;
    if (s * zoom >= targetPx) return Math.max(1, Math.round(s));
  }
  return Math.max(1, Math.round(10 * base));
}

/** How long a footer notification stays visible. */
const NOTICE_MS = 6000;

/** How the import dialog rebuilds a drawing when its settings change. */
interface ImportRebuilder {
  /** True when the drawing has open lines, so the gap tolerance matters. */
  hasSegments: boolean;
  rebuild: (gapToleranceUm: number, includeHidden: boolean) => ImportResult | Promise<ImportResult>;
}

export class App {
  private history: History;
  private renderer: CanvasRenderer;
  private canvas: HTMLCanvasElement;
  private isDark = true;
  private activeTool: AnyTool;
  private isPanning = false;
  private mouseDownOnCanvas = false;
  private isSpacePressed = false;
  private panStart: { x: number; y: number } | null = null;
  private panOrigin: { x: number; y: number } | null = null;
  private stopAutosave: (() => void) | null = null;
  private animFrame: number | null = null;
  private pendingRender = false;
  private filletRadius = 500;
  private clipboard: import('../types').Polygon[] = [];
  private duplicateCountX = 1;  // last-used additional copy count X
  private duplicateCountY = 0;  // last-used additional copy count Y
  private duplicatePitchX = 2000;   // µm — last-used Duplicate pitch X
  private duplicatePitchY = 2000;   // µm — last-used Duplicate pitch Y
  private drcConfig: DrcConfig = { ...DEFAULT_DRC_CONFIG };
  private drcErrors: DrcError[] = [];
  private drcInputs: [AppState['shapes'], AppState['layers'], DrcConfig] | null = null;
  private diffStep: 0 | 1 | 2 = 0;
  private diffBaseId: string | null = null;
  private currentDocId: string | null = null;
  private textCapHeightUm = 5000;
  private textLetterSpacingUm = 0;
  private annotationHeightUm = 3000;
  private currentDocName = '';
  private storageBannerTimer: ReturnType<typeof setTimeout> | null = null;
  private dragCounter = 0;
  private tempRefPoint: Point | null = null;
  /** Reused while an import dialog is open; released afterwards to free the WASM heap. */
  private readonly dwgWorker = new DwgWorkerClient();
  private dwgImportRunning = false;
  private dxfImportRunning = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.history = new History(createDefaultState());
    this.renderer = new CanvasRenderer(canvas, this.isDark);

    const toolCtx = {
      history: this.history,
      getSnap: (worldPt: Point) => this.getSnap(worldPt),
      getSelectionSnap: (movingShapes: import('../types').Polygon[], dragStartWorld: Point, currentMouseWorld: Point) =>
        this.getSelectionSnap(movingShapes, dragStartWorld, currentMouseWorld),
      requestRender: () => this.requestRender(),
      notify: (msg: string) => this.showNotify(msg),
    };
    this.activeTool = new SelectTool(toolCtx);
  }

  async init(): Promise<void> {
    // Update the header logo and screen-reader title with the configured app name
    const logoTextEl = document.getElementById('app-logo-text');
    if (logoTextEl) {
      if (config.appName === 'StencilDesigner3') {
        logoTextEl.innerHTML = 'Stencil<span style="color: var(--accent); font-weight: 400;">Designer</span><span style="color: var(--accent2); font-weight: 800;">3</span>';
      } else {
        logoTextEl.textContent = config.appName;
      }
    }
    const hiddenTitleEl = document.getElementById('app-title-hidden');
    if (hiddenTitleEl) {
      hiddenTitleEl.textContent = config.appName;
    }

    await migrateLegacyKey();

    try {
      const prefs = await loadPrefs();
      this.filletRadius = prefs.filletRadius;
      const rInput = document.getElementById('fillet-r') as HTMLInputElement | null;
      if (rInput) rInput.value = String(this.filletRadius);
      this.drcConfig = {
        minApertureUm: prefs.drcMinApertureUm,
        minSpacingUm: prefs.drcMinSpacingUm,
        minAreaUm2: prefs.drcMinAreaUm2 ?? 0,
        minCornerAngleDeg: prefs.drcMinCornerAngleDeg ?? 0,
      };
      const areaInput = document.getElementById('drc-min-area') as HTMLInputElement | null;
      const cornerInput = document.getElementById('drc-min-corner') as HTMLInputElement | null;
      if (areaInput) areaInput.value = UnitConverter.formatArea(this.drcConfig.minAreaUm2, this.history.state.displayUnit);
      if (cornerInput) cornerInput.value = String(this.drcConfig.minCornerAngleDeg);
      const aInput = document.getElementById('drc-min-aperture') as HTMLInputElement | null;
      const sInput = document.getElementById('drc-min-spacing') as HTMLInputElement | null;
      if (aInput) aInput.value = String(this.drcConfig.minApertureUm);
      if (sInput) sInput.value = String(this.drcConfig.minSpacingUm);
    } catch {
      // Ignore load errors
    }

    this.updateUnitUI();
    this.renderer.resize();
    this.setupEventListeners();

    this.stopAutosave = startDocAutosave(
      () => this.currentDocId,
      () => this.history.state,
      (msg) => this.showStorageFullBanner(msg)
    );

    this.requestRender();

    watchOtherTabs(() => {
      void this.showMessageModal({
        title: 'Open in another tab',
        message: 'StencilDesigner3 is open in another tab of this browser. '
          + 'Each tab saves its own copy, so the tab that saves last overwrites changes made in the other. '
          + 'Please work in only one tab.',
      });
    });

    window.addEventListener('resize', () => {
      this.renderer.resize();
      this.requestRender();
    });

    window.addEventListener('beforeunload', () => {
      if (this.currentDocId) void saveDoc(this.currentDocId, this.history.state);
    });

    // Restore last opened doc, or auto-create an initial Untitled
    try {
      const lastId = await getCurrentDocId();
      const docs = await listDocs();
      if (lastId && docs.some((d) => d.id === lastId)) {
        await this.openDoc(lastId);
      } else if (docs.length > 0) {
        await this.openDoc(docs[0].id);
      } else {
        await this.newDoc();
      }
    } catch {
      await this.newDoc();
    }
    // The last document could not be opened (e.g. it is from a newer version).
    if (!this.currentDocId) await this.newDoc();
  }

  private getSnap(worldPt: Point): SnapResult {
    const state = this.history.state;
    if (!state.snapEnabled) return { point: worldPt, kind: 'grid' };
    const layerMap = new Map(state.layers.map((l) => [l.name, l]));
    const interactiveShapes = state.shapes.filter((s) => {
      const l = layerMap.get(s.layer);
      return l && l.visible;
    });
    const subGs = subGridSize(state.gridSize);
    const effectiveGrid = subGs * state.zoom >= 8 ? subGs : state.gridSize;
    return findSnap(
      worldPt,
      interactiveShapes,
      effectiveGrid,
      state.snapRadius / state.zoom,
      undefined,
      this.tempRefPoint ?? undefined,
      this.referenceSnapSource(state)
    );
  }

  private referenceSnapSource(state: AppState): ReferenceSnapSource | undefined {
    if (!state.showReferences || state.references.length === 0) return undefined;
    return { index: referenceIndex(state.references), hiddenLayers: hiddenLayerNames(state.layers) };
  }

  private getSelectionSnap(
    movingShapes: import('../types').Polygon[],
    dragStartWorld: Point,
    currentMouseWorld: Point
  ): SelectionSnapResult {
    const state = this.history.state;
    if (!state.snapEnabled) {
      const rawDx = Math.round(currentMouseWorld.x - dragStartWorld.x);
      const rawDy = Math.round(currentMouseWorld.y - dragStartWorld.y);
      return { delta: { x: rawDx, y: rawDy }, kind: 'grid' };
    }
    const layerMap = new Map(state.layers.map((l) => [l.name, l]));
    const movingIds = new Set(movingShapes.map((s) => s.id));
    const staticShapes = state.shapes.filter((s) => {
      const l = layerMap.get(s.layer);
      return l && l.visible && !movingIds.has(s.id);
    });
    const subGs = subGridSize(state.gridSize);
    const effectiveGrid = subGs * state.zoom >= 8 ? subGs : state.gridSize;
    return findSelectionSnap(
      movingShapes,
      dragStartWorld,
      currentMouseWorld,
      staticShapes,
      effectiveGrid,
      state.snapRadius / state.zoom,
      this.tempRefPoint ?? undefined,
      this.referenceSnapSource(state)
    );
  }

  private requestRender(): void {
    if (this.pendingRender) return;
    this.pendingRender = true;
    this.animFrame = requestAnimationFrame(() => {
      this.pendingRender = false;
      this.doRender();
    });
  }

  private doRender(): void {
    const state = this.history.state;
    this.updateDrc(state);
    const rubberBand = this.activeTool instanceof SelectTool
      ? (this.activeTool.getRubberBand() ?? undefined)
      : undefined;
    const filletStatuses = this.activeTool instanceof FilletTool
      ? this.activeTool.getVertexStatuses()
      : undefined;
    this.renderer.render(
      state,
      this.activeTool.getDraft() ?? undefined,
      this.activeTool.getSnap() ?? undefined,
      this.activeTool.showsAllVertices(),
      rubberBand,
      filletStatuses,
      this.drcErrors,
      this.diffStep === 2 ? (this.diffBaseId ?? undefined) : undefined,
      {
        measureOverlay: this.activeTool instanceof MeasureTool
          ? (this.activeTool.getMeasureOverlay() ?? undefined) : undefined,
        dimDraft: this.activeTool instanceof DimensionTool
          ? (this.activeTool.getDimDraft() ?? undefined)
          : this.activeTool instanceof CenterlineTool
            ? (this.activeTool.getDimDraft(state) ?? undefined)
            : this.activeTool instanceof ArrowTool
              ? (this.activeTool.getRendererExtras().dimDraft ?? undefined)
              : undefined,
        selectedDimIds: new Set(state.selection.filter((s) => s.type === 'dimension').map((s) => s.shapeId)),
        selectedAnnotationIds: new Set(state.selection.filter((s) => s.type === 'annotation').map((s) => s.shapeId)),
        annotationPreviewPt: this.activeTool instanceof AnnotationTool
          ? (this.activeTool.getPreviewPt() ?? undefined) : undefined,
        textPreviewPolys: this.activeTool instanceof TextTool
          ? (this.activeTool.getTextPreviewPolys() ?? undefined)
          : undefined,
        drawHud: (this.activeTool instanceof RectTool || this.activeTool instanceof CircleTool)
          ? (this.activeTool.getDrawHud(state.displayUnit) ?? undefined)
          : undefined,
        selectionSnap: this.activeTool instanceof SelectTool
          ? (this.activeTool.getSelectionSnapResult() ?? undefined)
          : undefined,
        tempRefPoint: this.tempRefPoint ?? undefined,
      },
    );
    this.updateFooter(state);
    this.updateRightPanel(state);
    this.updateUndoButtons();
    document.getElementById('btn-snap')?.classList.toggle('active', state.snapEnabled);
  }

  /** Re-runs the DRC only when its inputs change, so panning and zooming stay cheap. */
  private updateDrc(state: AppState): void {
    const prev = this.drcInputs;
    if (prev && prev[0] === state.shapes && prev[1] === state.layers && prev[2] === this.drcConfig) return;
    this.drcInputs = [state.shapes, state.layers, this.drcConfig];
    this.drcErrors = runDrc(state.shapes, state.layers, this.drcConfig, state.displayUnit);
  }

  private setupEventListeners(): void {
    this.canvas.addEventListener('mousedown', (e) => this.onMouseDown(e));
    this.canvas.addEventListener('mousemove', (e) => this.onMouseMove(e));
    // Listen on window so a release outside the canvas still ends drags and pans
    window.addEventListener('mouseup', (e) => this.onMouseUp(e));
    this.canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.canvas.addEventListener('dblclick', (e) => this.onDblClick(e));

    document.addEventListener('keydown', (e) => this.onKeyDown(e));
    document.addEventListener('keyup', (e) => this.onKeyUp(e));
    window.addEventListener('blur', () => {
      if (this.isSpacePressed) {
        this.isSpacePressed = false;
        this.updateCursor();
      }
    });

    // Toolbar buttons
    document.querySelectorAll('[data-tool]').forEach((el) => {
      el.addEventListener('click', () => {
        this.setTool(el.getAttribute('data-tool') as ToolType);
      });
    });

    // Action buttons
    document.getElementById('btn-undo')?.addEventListener('click', () => this.undo());
    document.getElementById('btn-redo')?.addEventListener('click', () => this.redo());
    document.getElementById('btn-delete')?.addEventListener('click', () => this.deleteSelected());
    document.getElementById('btn-union')?.addEventListener('click', () => this.doUnion());
    document.getElementById('btn-difference')?.addEventListener('click', () => this.doDifference());
    document.getElementById('btn-copy-btn')?.addEventListener('click', () => this.doDuplicate());
    document.getElementById('btn-file-menu')?.addEventListener('click', (e) => toggleFileMenu(e));
    document.getElementById('file-menu')?.addEventListener('click', (e) => {
      const item = (e.target as HTMLElement).closest('.file-menu-item') as HTMLElement | null;
      if (!item) return;
      closeFileMenu();
      switch (item.dataset.action) {
        case 'new-doc':        void this.newDoc(); break;
        case 'open-doc':       void this.showFileManager(); break;
        case 'open-from-disk': document.getElementById('project-file-input')?.click(); break;
        case 'import-dxf':     void this.importDxf(); break;
        case 'import-dwg':     void this.importDwg(); break;
        case 'export-dxf':     this.exportDxf(); break;
        case 'export-pdf':     void this.exportPdf(); break;
      }
    });
    document.getElementById('btn-theme')?.addEventListener('click', () => this.toggleTheme());
    document.getElementById('btn-clear')?.addEventListener('click', () => { void this.clearCurrentDoc(); });
    document.getElementById('btn-snap')?.addEventListener('click', () => this.toggleSnap());
    document.getElementById('btn-fit')?.addEventListener('click', () => this.fitToContent());
    document.getElementById('btn-help')?.addEventListener('click', () => this.toggleHelpModal());
    document.getElementById('shortcut-close')?.addEventListener('click', () => this.closeHelpModal());
    document.getElementById('footer-zoom')?.addEventListener('click', (e) => toggleZoomMenu(e));
    document.getElementById('btn-zoom-in')?.addEventListener('click', () => this.zoomStep(1));
    document.getElementById('btn-zoom-out')?.addEventListener('click', () => this.zoomStep(-1));
    document.querySelectorAll('.zoom-menu-item').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const val = (e.currentTarget as HTMLElement).dataset.zoom;
        if (val === 'fit') {
          this.fitToContent();
        } else {
          const cx = this.canvas.clientWidth / 2;
          const cy = this.canvas.clientHeight / 2;
          this.setZoom(parseFloat(val!), cx, cy);
          this.requestRender();
        }
        closeZoomMenu();
      });
    });
    document.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      if (!t.closest('#zoom-menu, #footer-zoom, #btn-zoom-in, #btn-zoom-out')) {
        closeZoomMenu();
      }
      if (!t.closest('#file-menu, #btn-file-menu')) {
        closeFileMenu();
      }
    });
    document.getElementById('footer-unit')?.addEventListener('click', () => this.toggleUnit());

    // Layer panel buttons
    document.getElementById('btn-layer-add')?.addEventListener('click', () => this.addLayer());
    document.getElementById('btn-layer-move-shapes')?.addEventListener('click', () => this.moveSelectedToActiveLayer());

    bindPanelInputs({
      history: this.history,
      getActiveTool: () => this.activeTool,
      requestRender: () => this.requestRender(),
      setTextCapHeight: (um) => { this.textCapHeightUm = um; },
      setTextLetterSpacing: (um) => { this.textLetterSpacingUm = um; },
      setAnnotationHeight: (um) => { this.annotationHeightUm = um; },
      setFilletRadius: (um) => { this.filletRadius = um; },
      getDrcConfig: () => this.drcConfig,
      setDrcConfig: (cfg) => { this.drcConfig = cfg; },
      notify: (msg) => this.showNotify(msg),
    });

    // Reference lines panel
    document.getElementById('reference-show')?.addEventListener('change', (e) => {
      this.history.state.showReferences = (e.target as HTMLInputElement).checked;
      markDirty();
      this.requestRender();
    });
    document.getElementById('btn-reference-remove')?.addEventListener('click', () => {
      if (this.history.state.references.length === 0) return;
      this.history.execute(new RemoveReferencesCommand());
      markDirty();
      this.requestRender();
    });

    // DXF file input
    const fileInput = document.getElementById('dxf-file-input') as HTMLInputElement | null;
    fileInput?.addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file) {
        void this.loadDxfFile(file).finally(() => {
          fileInput.value = '';
        });
      }
    });

    // DWG file input
    const dwgFileInput = document.getElementById('dwg-file-input') as HTMLInputElement | null;
    dwgFileInput?.addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file) {
        void this.loadDwgFile(file).then(() => {
          if (dwgFileInput) dwgFileInput.value = '';
        });
      }
    });

    // Project file input (File > Open from Disk…)
    const projectFileInput = document.getElementById('project-file-input') as HTMLInputElement | null;
    projectFileInput?.addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file) {
        void this.importProjectFile(file).then(() => { projectFileInput.value = ''; });
      }
    });

    // Drag-and-drop file import
    const dropOverlay = document.getElementById('drop-overlay') as HTMLElement | null;
    document.addEventListener('dragenter', (e) => {
      e.preventDefault();
      if (this.isAnyModalOpen()) return;
      this.dragCounter++;
      if (dropOverlay) dropOverlay.hidden = false;
    });
    document.addEventListener('dragover', (e) => { e.preventDefault(); });
    document.addEventListener('dragleave', () => {
      this.dragCounter--;
      if (this.dragCounter <= 0) {
        this.dragCounter = 0;
        if (dropOverlay) dropOverlay.hidden = true;
      }
    });
    document.addEventListener('drop', (e) => {
      e.preventDefault();
      this.dragCounter = 0;
      if (dropOverlay) dropOverlay.hidden = true;
      if (this.isAnyModalOpen()) return;
      const file = e.dataTransfer?.files[0];
      if (!file) return;
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      if (ext === 'dxf') {
        void this.loadDxfFile(file);
      } else if (ext === 'dwg') {
        void this.loadDwgFile(file);
      } else if (ext === 'sd3' || ext === 'stencil' || ext === 'json') {
        void this.importProjectFile(file);
      } else {
        void this.showMessageModal({ title: 'Import', message: `Unsupported file type: .${ext}\nDrop a .dxf, .dwg or .sd3 file.` });
      }
    });
  }

  private isAnyModalOpen(): boolean {
    return [...document.querySelectorAll<HTMLElement>('.modal-overlay')]
      .some((el) => el.style.display !== 'none');
  }

  private getCanvasPt(e: MouseEvent): { canvasPt: Point; worldPt: Point } {
    const rect = this.canvas.getBoundingClientRect();
    const canvasPt = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    const state = this.history.state;
    const worldPt = canvasToWorld(canvasPt.x, canvasPt.y, state);
    return { canvasPt, worldPt };
  }

  private onMouseDown(e: MouseEvent): void {
    this.mouseDownOnCanvas = true;
    if (e.button === 2 || (e.button === 1) || (e.button === 0 && this.isSpacePressed)) {
      // Right, middle, or left + Space: pan
      this.isPanning = true;
      this.panStart = { x: e.clientX, y: e.clientY };
      const state = this.history.state;
      this.panOrigin = { x: state.panX, y: state.panY };
      this.updateCursor();
      return;
    }

    const { canvasPt, worldPt } = this.getCanvasPt(e);
    if (this.diffStep > 0) { this.handleDiffClick(canvasPt); return; }


    this.activeTool.onMouseDown(worldPt, canvasPt, e.shiftKey, this.history.state);
  }

  private onMouseMove(e: MouseEvent): void {
    if (this.isPanning && this.panStart && this.panOrigin) {
      const dx = e.clientX - this.panStart.x;
      const dy = e.clientY - this.panStart.y;
      const state = this.history.state;
      // Mutate view state directly (not a command - view state is not undoable)
      (state as AppState).panX = this.panOrigin.x + dx;
      (state as AppState).panY = this.panOrigin.y + dy;
      this.requestRender();
      return;
    }

    const { canvasPt, worldPt } = this.getCanvasPt(e);
    if (this.diffStep === 0) this.activeTool.onMouseMove(worldPt, canvasPt, e.shiftKey, this.history.state);

    // Update cursor position in footer
    const cursorX = document.getElementById('footer-cx');
    const cursorY = document.getElementById('footer-cy');
    if (cursorX) cursorX.textContent = UnitConverter.formatOutput(worldPt.x, this.history.state.displayUnit);
    if (cursorY) cursorY.textContent = UnitConverter.formatOutput(worldPt.y, this.history.state.displayUnit);

    const relCoords = document.getElementById('footer-rel-coords');
    const relCoordsVal = document.getElementById('footer-rc');
    if (this.tempRefPoint) {
      const dX = worldPt.x - this.tempRefPoint.x;
      const dY = worldPt.y - this.tempRefPoint.y;
      const unit = this.history.state.displayUnit;
      if (relCoordsVal) {
        relCoordsVal.textContent = `dX: ${UnitConverter.formatOutput(dX, unit, true)}, dY: ${UnitConverter.formatOutput(dY, unit, true)}`;
      }
      if (relCoords) relCoords.style.display = '';
    } else {
      if (relCoords) relCoords.style.display = 'none';
    }
  }

  private onMouseUp(e: MouseEvent): void {
    // Ignore releases that did not start with a press on the canvas (e.g. toolbar clicks)
    if (!this.mouseDownOnCanvas) return;
    this.mouseDownOnCanvas = false;
    if (this.isPanning) {
      this.isPanning = false;
      this.panStart = null;
      this.panOrigin = null;
      this.updateCursor();
      return;
    }

    const { canvasPt, worldPt } = this.getCanvasPt(e);
    if (this.diffStep === 0) this.activeTool.onMouseUp(worldPt, canvasPt, e.shiftKey, this.history.state);
  }

  private onDblClick(e: MouseEvent): void {
    if (this.activeTool instanceof PolygonTool) {
      // Double-click fires mousedown twice before dblclick; the second mousedown already
      // added a duplicate vertex — remove it, then commit with what we have.
      (this.activeTool as PolygonTool).commitFromDblClick(this.history.state);
      return;
    }

    // Double-click on annotation → switch to annotation tool and open editor
    if (this.activeTool instanceof SelectTool) {
      const { canvasPt } = this.getCanvasPt(e);
      const state = this.history.state;
      const layerMap = new Map(state.layers.map((l) => [l.name, l]));
      const visibleAnns = state.annotations.filter((a) => {
        const l = layerMap.get(a.layer);
        return l && l.visible && !l.locked;
      });
      const hit = hitTestAnnotation(canvasPt.x, canvasPt.y, visibleAnns, state);
      if (hit) {
        const ann = state.annotations.find((a) => a.id === hit.id);
        if (ann) {
          this.setTool('annotation');
          const tool = this.activeTool;
          if (tool instanceof AnnotationTool) tool.startEdit(ann, canvasPt);
        }
      }
    }
  }

  private setZoom(newZoom: number, anchorCanvasX?: number, anchorCanvasY?: number): void {
    const state = this.history.state;
    // Lower bound must be small enough to fit large drawings (e.g. multi-metre
    // DWG sheets): 1e-9 px/µm fits content up to roughly 500 km wide.
    const z = Math.max(1e-9, Math.min(50, newZoom));
    if (anchorCanvasX !== undefined && anchorCanvasY !== undefined) {
      state.panX = anchorCanvasX - (anchorCanvasX - state.panX) * (z / state.zoom);
      state.panY = anchorCanvasY - (anchorCanvasY - state.panY) * (z / state.zoom);
    }
    state.zoom = z;
    state.gridSize = computeNiceGridSize(z);
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const state = this.history.state;
    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    this.setZoom(state.zoom * factor, mx, my);
    this.requestRender();
  }

  private updateCursor(): void {
    if (this.isPanning) {
      this.canvas.style.cursor = 'grabbing';
    } else if (this.isSpacePressed) {
      this.canvas.style.cursor = 'grab';
    } else if (this.diffStep > 0) {
      this.canvas.style.cursor = 'crosshair';
    } else {
      this.canvas.style.cursor = '';
    }
  }

  private onKeyUp(e: KeyboardEvent): void {
    if (e.key === ' ' || e.code === 'Space') {
      const target = e.target as HTMLElement;
      const inInput = target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || target instanceof HTMLSelectElement
        || (target instanceof HTMLElement && target.isContentEditable);
      const editingText = (this.activeTool instanceof TextTool && this.activeTool.isEditing())
        || (this.activeTool instanceof AnnotationTool && this.activeTool.isEditing());

      if (!inInput && !editingText) {
        this.isSpacePressed = false;
        this.updateCursor();
      }
    }
  }

  private onKeyDown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement;
    const inInput = target instanceof HTMLInputElement
      || target instanceof HTMLTextAreaElement
      || target instanceof HTMLSelectElement
      || (target instanceof HTMLElement && target.isContentEditable);
    const editingText = (this.activeTool instanceof TextTool && this.activeTool.isEditing())
      || (this.activeTool instanceof AnnotationTool && this.activeTool.isEditing());

    if (e.key === ' ' || e.code === 'Space') {
      if (!inInput && !editingText && !this.isAnyModalOpen()) {
        e.preventDefault();
        if (!this.isSpacePressed) {
          this.isSpacePressed = true;
          this.updateCursor();
        }
        return;
      }
    }

    if (e.ctrlKey || e.metaKey) {
      // Compare case-insensitively: Shift and CapsLock turn e.key into 'Z' etc.
      const key = e.key.toLowerCase();
      // Ctrl+Shift+Z must be checked before plain Ctrl+Z
      if (key === 'z' && e.shiftKey) {
        if (inInput || editingText || this.isAnyModalOpen()) return;
        e.preventDefault(); this.redo(); return;
      }
      if (key === 'z') {
        if (inInput || editingText || this.isAnyModalOpen()) return;
        e.preventDefault(); this.undo(); return;
      }
      if (key === 'y') {
        if (inInput || editingText || this.isAnyModalOpen()) return;
        e.preventDefault(); this.redo(); return;
      }
      if (key === 's') { e.preventDefault(); if (this.currentDocId) void saveDoc(this.currentDocId, this.history.state); return; }
      // Clipboard / selection shortcuts — skip when focus is in an input, modal is open, or text tool is
      // editing; leave Shift-modified combos (e.g. Ctrl+Shift+C = devtools) to the browser
      if (!inInput && !editingText && !this.isAnyModalOpen() && !e.shiftKey) {
        if (key === 'a') { e.preventDefault(); this.selectAll(); return; }
        if (key === 'c') { e.preventDefault(); this.copySelectedToClipboard(); return; }
        if (key === 'x') { e.preventDefault(); this.cutSelected(); return; }
        if (key === 'v') { e.preventDefault(); this.pasteFromClipboard(); return; }
        if (key === 'd') { e.preventDefault(); void this.doDuplicate(); return; }
      }
    }
    if (!inInput && !this.isAnyModalOpen() && !e.ctrlKey && !e.metaKey) {
      if (e.key === '?' || e.key === 'h' || e.key === 'H') { e.preventDefault(); this.toggleHelpModal(); return; }
      if (e.key === 'o' || e.key === 'O') {
        e.preventDefault();
        if (this.tempRefPoint) {
          this.tempRefPoint = null;
          this.showNotify("Temporary reference point cleared.");
          const relCoords = document.getElementById('footer-rel-coords');
          if (relCoords) relCoords.style.display = 'none';
          this.requestRender();
        }
        return;
      }
      if (e.key === 'g' || e.key === 'G') {
        e.preventDefault();
        const activeSnap = this.activeTool.getSnap();
        if (activeSnap) {
          const pt = activeSnap.point;
          if (this.tempRefPoint && this.tempRefPoint.x === pt.x && this.tempRefPoint.y === pt.y) {
            this.tempRefPoint = null;
            this.showNotify("Temporary reference point cleared.");
            const relCoords = document.getElementById('footer-rel-coords');
            if (relCoords) relCoords.style.display = 'none';
          } else {
            this.tempRefPoint = pt;
            const unit = this.history.state.displayUnit;
            const xStr = UnitConverter.formatOutput(pt.x, unit, true);
            const yStr = UnitConverter.formatOutput(pt.y, unit, true);
            this.showNotify(`Temporary reference point set at (${xStr}, ${yStr}).`);
            const relCoords = document.getElementById('footer-rel-coords');
            const relCoordsVal = document.getElementById('footer-rc');
            if (relCoordsVal) {
              relCoordsVal.textContent = `dX: ${UnitConverter.formatOutput(0, unit, true)}, dY: ${UnitConverter.formatOutput(0, unit, true)}`;
            }
            if (relCoords) relCoords.style.display = '';
          }
        } else {
          if (this.tempRefPoint) {
            this.tempRefPoint = null;
            this.showNotify("Temporary reference point cleared.");
            const relCoords = document.getElementById('footer-rel-coords');
            if (relCoords) relCoords.style.display = 'none';
          }
        }
        this.requestRender();
        return;
      }
      if (e.key === 'v' || e.key === 'V') { this.setTool('select'); return; }
      if (e.key === 'r' || e.key === 'R') { this.setTool('rect'); return; }
      if (e.key === 'c' || e.key === 'C') { this.setTool('circle'); return; }
      if (e.key === 'p' || e.key === 'P') { this.setTool('polygon'); return; }
      if (e.key === 'f' || e.key === 'F') { this.setTool('fillet'); return; }
      if (e.key === 'k' || e.key === 'K') { this.setTool('cut'); return; }
      if (e.key === 'm' || e.key === 'M') { this.setTool('measure'); return; }
      if (e.key === 'd' || e.key === 'D') { this.setTool('dimension'); return; }
      if (e.key === 'l' || e.key === 'L') { this.setTool('centerline'); return; }
      if (e.key === 'a' || e.key === 'A') { this.setTool('arrow'); return; }
      if (e.key === 't' || e.key === 'T') { this.setTool('text'); return; }
      if (e.key === 'n' || e.key === 'N') { this.setTool('annotation'); return; }
      if (e.key === 's' || e.key === 'S' || e.key === 'F9') { e.preventDefault(); this.toggleSnap(); return; }
      if (e.key === 'Home') { e.preventDefault(); this.fitToContent(); return; }
      if (e.key === '+' || e.key === '=') { e.preventDefault(); this.zoomStep(1); return; }
      if (e.key === '-') { e.preventDefault(); this.zoomStep(-1); return; }
      if (e.key === '0') { e.preventDefault(); this.resetZoom(); return; }
      // Arrow key nudge — active only in select tool with a selection
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const state = this.history.state;
        if (state.selection.length > 0 && state.activeTool === 'select') {
          e.preventDefault();
          const step = state.gridSize * (e.shiftKey ? 10 : 1);
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
          this.history.execute(new MoveCommand(state.selection, dx, dy));
          markDirty();
          this.requestRender();
          return;
        }
      }
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && !this.isAnyModalOpen()) {
      // PolygonTool in progress consumes Backspace to pop the last vertex
      if (!inInput && this.activeTool instanceof PolygonTool && this.activeTool.isDrawing()) {
        // handled by onKeyDown below
      } else if (!inInput) {
        this.deleteSelected();
      }
    }
    if (e.key === 'Escape') {
      if (this.closeEscapableDialog(target)) return;
      this.cancelDiffMode();
      this.closeHelpModal();
      // Let focused inputs and open modals handle Escape themselves
      if (!inInput && !this.isAnyModalOpen()) this.activeTool.cancel();
      if (!inInput && this.tempRefPoint) {
        this.tempRefPoint = null;
        this.showNotify("Temporary reference point cleared.");
        const relCoords = document.getElementById('footer-rel-coords');
        if (relCoords) relCoords.style.display = 'none';
      }
    }
    if (!inInput && !this.isAnyModalOpen()) {
      this.activeTool.onKeyDown(e.key, this.history.state);
    }
  }

  /** Closes the dialog that has no Escape handling of its own. Returns true if one was closed. */
  private closeEscapableDialog(target: HTMLElement): boolean {
    const open = (id: string) => {
      const el = document.getElementById(id);
      return !!el && el.style.display !== 'none';
    };
    // A dialog on top (confirmation, input, copy, PDF) handles Escape itself.
    if (['message-modal', 'input-modal', 'duplicate-modal', 'pdf-modal'].some(open)) return false;
    if (open('dxf-import-modal')) {
      document.getElementById('dxf-import-cancel')?.click();
      return true;
    }
    if (open('layer-delete-modal')) {
      document.getElementById('layer-delete-cancel')?.click();
      return true;
    }
    // The rename field of the document list handles its own Escape.
    if (open('file-manager-modal') && !target.classList.contains('fm-name-input')) {
      document.getElementById('fm-close')?.click();
      return true;
    }
    return false;
  }

  setTool(tool: ToolType): void {
    this.cancelDiffMode();
    this.activeTool.cancel();
    const toolCtx = {
      history: this.history,
      getSnap: (worldPt: Point) => this.getSnap(worldPt),
      getSelectionSnap: (movingShapes: import('../types').Polygon[], dragStartWorld: Point, currentMouseWorld: Point) =>
        this.getSelectionSnap(movingShapes, dragStartWorld, currentMouseWorld),
      requestRender: () => this.requestRender(),
      notify: (msg: string) => this.showNotify(msg),
    };

    // Update active tool state
    const state = this.history.state;
    state.activeTool = tool;

    switch (tool) {
      case 'select': case 'move': this.activeTool = new SelectTool(toolCtx); break;
      case 'rect': this.activeTool = new RectTool(toolCtx); break;
      case 'circle': this.activeTool = new CircleTool(toolCtx); break;
      case 'polygon': this.activeTool = new PolygonTool(toolCtx); break;
      case 'fillet': this.activeTool = new FilletTool(toolCtx, this.filletRadius); break;
      case 'cut': this.activeTool = new CutTool(toolCtx); break;
      case 'measure': this.activeTool = new MeasureTool(toolCtx); break;
      case 'dimension': this.activeTool = new DimensionTool(toolCtx); break;
      case 'centerline': this.activeTool = new CenterlineTool(toolCtx); break;
      case 'arrow': this.activeTool = new ArrowTool(toolCtx); break;
      case 'text': {
        const tt = new TextTool(toolCtx);
        tt.setParams(this.textCapHeightUm, this.textLetterSpacingUm);
        this.activeTool = tt;
        break;
      }
      case 'annotation': {
        this.activeTool = new AnnotationTool(toolCtx, this.annotationHeightUm);
        break;
      }
      default: this.activeTool = new SelectTool(toolCtx);
    }

    // Update toolbar highlight
    document.querySelectorAll('[data-tool]').forEach((el) => {
      el.classList.toggle('active', el.getAttribute('data-tool') === tool);
    });

    this.requestRender();
  }

  /** True while a shape is being dragged: history edits would be overwritten when the drag ends. */
  private isMovingSelection(): boolean {
    return this.activeTool instanceof SelectTool && this.activeTool.isMoving();
  }

  undo(): void {
    if (this.isMovingSelection()) return;
    if (this.history.undo()) {
      this.pruneSelection();
      markDirty();
    }
    this.requestRender();
  }

  redo(): void {
    if (this.isMovingSelection()) return;
    if (this.history.redo()) {
      this.pruneSelection();
      markDirty();
    }
    this.requestRender();
  }

  /** Drop selection entries whose target no longer exists after undo/redo. */
  private pruneSelection(): void {
    const state = this.history.state;
    const ids = new Set<string>([
      ...state.shapes.map((s) => s.id),
      ...state.dimensions.map((d) => d.id),
      ...state.annotations.map((a) => a.id),
    ]);
    if (state.selection.every((s) => ids.has(s.shapeId))) return;
    state.selection = state.selection.filter((s) => ids.has(s.shapeId));
  }

  deleteSelected(): void {
    if (this.isMovingSelection()) return;
    const state = this.history.state;
    if (state.selection.length === 0) return;
    this.history.execute(new DeleteCommand(state.selection));
    markDirty();
    this.requestRender();
  }

  async doUnion(): Promise<void> {
    const state = this.history.state;
    const sel = state.selection;
    if (sel.length < 2) {
      await this.showMessageModal({ title: 'Union', message: 'Select at least 2 shapes for Union.' });
      return;
    }
    const countBefore = state.shapes.length;
    this.history.execute(new UnionCommand(sel));
    if (this.history.state.shapes.length === countBefore) {
      this.showNotify('The selected shapes do not touch, so they stay separate.');
    }
    markDirty();
    this.requestRender();
  }

  doDifference(): void {
    this.cancelDiffMode();
    this.diffStep = 1;
    const prevSel = this.history.state.selection;
    if (prevSel.length > 0) {
      this.history.state.selection = [];
    }
    this.canvas.style.cursor = 'crosshair';
    document.getElementById('btn-difference')?.classList.add('active');
    this.requestRender();
  }

  private cancelDiffMode(): void {
    if (this.diffStep === 0) return;
    this.diffStep = 0;
    this.diffBaseId = null;
    this.canvas.style.cursor = '';
    document.getElementById('btn-difference')?.classList.remove('active');
    this.requestRender();
  }

  private handleDiffClick(canvasPt: Point): void {
    const state = this.history.state;
    const layerMap = new Map(state.layers.map((l) => [l.name, l]));
    const interactiveShapes = state.shapes.filter((s) => {
      const l = layerMap.get(s.layer);
      return l && l.visible && !l.locked;
    });
    const hit = hitTest(canvasPt.x, canvasPt.y, interactiveShapes, state, state.snapRadius);
    if (!hit || hit.type !== 'polygon') return;

    if (this.diffStep === 1) {
      this.diffBaseId = hit.shapeId;
      this.diffStep = 2;
      this.requestRender();
    } else if (this.diffStep === 2 && this.diffBaseId !== null) {
      if (hit.shapeId === this.diffBaseId) return;
      const baseSel: Selection = { type: 'polygon', shapeId: this.diffBaseId, index: -1, holeIndex: -1 };
      const cutSel: Selection = { type: 'polygon', shapeId: hit.shapeId, index: -1, holeIndex: -1 };
      const a = polygonBbox(state.shapes.find((s) => s.id === this.diffBaseId)!);
      const b = polygonBbox(state.shapes.find((s) => s.id === hit.shapeId)!);
      if (a.maxX <= b.minX || b.maxX <= a.minX || a.maxY <= b.minY || b.maxY <= a.minY) {
        this.showNotify('The shapes do not overlap, so nothing was cut.');
        this.cancelDiffMode();
        return;
      }
      this.history.execute(new DifferenceCommand(baseSel, cutSel));
      markDirty();
      this.diffStep = 0;
      this.diffBaseId = null;
      this.canvas.style.cursor = '';
      document.getElementById('btn-difference')?.classList.remove('active');
      this.requestRender();
    }
  }

  selectAll(): void {
    const state = this.history.state;
    const layerMap = new Map(state.layers.map((l) => [l.name, l]));
    const selectable = state.shapes.filter((s) => {
      const l = layerMap.get(s.layer);
      return l && l.visible && !l.locked;
    });
    if (selectable.length === 0) return;
    const newSel = selectable.map((s) => ({
      type: 'polygon' as const, shapeId: s.id, index: -1, holeIndex: -1,
    }));
    const currentIds = new Set(state.selection.map((s) => s.shapeId));
    const newIds = new Set(newSel.map((s) => s.shapeId));
    const unchanged = currentIds.size === newIds.size && [...newIds].every((id) => currentIds.has(id));
    if (unchanged) return;
    state.selection = newSel;
    this.requestRender();
  }

  duplicateSelected(): void {
    const state = this.history.state;
    if (state.selection.length === 0) return;
    this.history.execute(new DuplicateCommand(state.selection, 1, 0, this.duplicatePitchX, this.duplicatePitchY));
    markDirty();
    this.requestRender();
  }

  copySelectedToClipboard(): void {
    const state = this.history.state;
    const ids = new Set(
      state.selection.filter((s) => s.type === 'polygon').map((s) => s.shapeId),
    );
    if (ids.size === 0) return;
    this.clipboard = state.shapes
      .filter((s) => ids.has(s.id))
      .map((s) => clonePolygon(s));
  }

  pasteFromClipboard(): void {
    if (this.clipboard.length === 0) return;
    const state = this.history.state;
    const layerMap = new Map(state.layers.map((l) => [l.name, l]));
    // A shape whose layer was deleted goes to the active layer; locked or hidden layers are refused.
    const target = this.clipboard.map((p) => (layerMap.has(p.layer) ? p : { ...p, layer: state.activeLayerName }));
    const allowed = target.filter((p) => {
      const l = layerMap.get(p.layer);
      return !l || (!l.locked && l.visible);
    });
    if (allowed.length === 0) {
      this.showNotify('Cannot paste: the layer is locked or hidden.');
      return;
    }
    if (allowed.length < target.length) {
      this.showNotify(`${target.length - allowed.length} shape(s) were not pasted: their layer is locked or hidden.`);
    }
    const pasted = allowed.map((p) => translatePolygon(p, this.duplicatePitchX, this.duplicatePitchY));
    this.clipboard = pasted.map((p) => clonePolygon(p));
    this.history.execute(new PasteCommand(pasted));
    markDirty();
    this.requestRender();
  }

  cutSelected(): void {
    this.copySelectedToClipboard();
    this.deleteSelected();
  }

  async doDuplicate(): Promise<void> {
    const state = this.history.state;
    if (state.selection.length === 0) return;
    const result = await this.showDuplicateModal();
    if (result === null) return;
    this.history.execute(new DuplicateCommand(state.selection, result.nx, result.ny, result.pitchX, result.pitchY));
    markDirty();
    this.requestRender();
  }

  async importDxf(): Promise<void> {
    document.getElementById('dxf-file-input')?.click();
  }

  private async loadDxfFile(file: File): Promise<void> {
    if (this.dxfImportRunning) {
      this.showNotify('A DXF import is already in progress.');
      return;
    }
    this.dxfImportRunning = true;
    try {
      this.setLoading(true, 'Parsing DXF…');
      let result: ImportResult;
      try {
        const text = decodeDxf(new Uint8Array(await file.arrayBuffer()));
        result = await importDxf(text);
      } catch (e) {
        this.setLoading(false);
        await this.showMessageModal({
          title: 'Import DXF',
          message: `DXF import failed: ${e instanceof Error ? e.message : e}`,
        });
        return;
      }
      // The overlay sits above modals, so hide it before the dialog opens.
      this.setLoading(false);
      try {
        await this.showImportDialog(result, file.name, {
          hasSegments: !!result.source?.segments.length,
          rebuild: (gapToleranceUm, includeHidden) => rechainImport(result, gapToleranceUm, includeHidden),
        });
      } catch (e) {
        await this.showMessageModal({
          title: 'Import DXF',
          message: `DXF import failed: ${e instanceof Error ? e.message : e}`,
        });
      }
    } finally {
      this.setLoading(false);
      this.dxfImportRunning = false;
    }
  }

  async importDwg(): Promise<void> {
    document.getElementById('dwg-file-input')?.click();
  }

  private async loadDwgFile(file: File): Promise<void> {
    // The worker retains one drawing, until its import dialog is closed.
    if (this.dwgImportRunning) {
      this.showNotify('A DWG import is already in progress.');
      return;
    }
    this.dwgImportRunning = true;
    try {
      this.setLoading(true, 'Parsing DWG…');
      let parsed: DwgImport;
      try {
        parsed = await this.dwgWorker.parse(await file.arrayBuffer());
      } catch (e) {
        this.setLoading(false);
        await this.showMessageModal({
          title: 'Import DWG',
          message: `DWG import failed: ${e instanceof Error ? e.message : e}`,
        });
        return;
      }
      // Hide the overlay before showing any modal — it sits above modals (z-index)
      // and would otherwise block interaction with the import dialog.
      this.setLoading(false);
      await this.showImportDialog(parsed.result, file.name, {
        hasSegments: parsed.hasSegments,
        rebuild: async (gapToleranceUm, includeHidden) =>
          (await this.dwgWorker.rebuild(gapToleranceUm, includeHidden)).result,
      });
    } finally {
      this.dwgWorker.release();
      this.dwgImportRunning = false;
    }
  }

  /** Toggles the loading overlay. */
  private setLoading(show: boolean, message?: string): void {
    const overlay = document.getElementById('loading-overlay') as HTMLElement | null;
    if (!overlay) return;
    if (show && message) {
      const msg = document.getElementById('loading-message');
      if (msg) msg.textContent = message;
    }
    overlay.hidden = !show;
  }

  private isDocumentEmpty(): boolean {
    const s = this.history.state;
    return s.shapes.length === 0 && s.dimensions.length === 0 && s.annotations.length === 0
      && s.references.length === 0;
  }

  /**
   * Makes the current document ready to receive an imported drawing: an empty one is
   * reused, otherwise a new document named after the file is opened. Returns the name
   * of the newly opened document, '' when reused, or null when switching failed.
   */
  private async prepareImportTarget(fileName: string): Promise<string | null> {
    const baseName = fileName.replace(/\.(dxf|dwg)$/i, '') || 'Untitled';
    const docs = await listDocs();

    if (this.isDocumentEmpty()) {
      const id = this.currentDocId;
      if (id && /^Untitled( \d+)?$/.test(this.currentDocName)) {
        const name = uniqueDocName(docs.filter((d) => d.id !== id), baseName);
        await renameDoc(id, name);
        this.currentDocName = name;
        this.updateDocNameLabel();
      }
      return '';
    }

    const meta = await createDoc(uniqueDocName(docs, baseName));
    await this.openDoc(meta.id);
    if (this.currentDocId !== meta.id) {
      await deleteDoc(meta.id);
      return null;
    }
    return meta.name;
  }

  private async showImportDialog(
    parsed: ImportResult, fileName: string, source: ImportRebuilder,
  ): Promise<void> {
    // Replaced whenever the gap tolerance changes.
    let result = parsed;
    // Open paths may still become shapes with a wider gap tolerance.
    if (result.polygons.length === 0 && !result.openPaths?.length && !result.annotations?.length
      && !result.hiddenCount) {
      const ignored = Object.entries(result.ignoredCounts)
        .map(([k, n]) => `${k}: ${n}`)
        .join('\n');
      await this.showMessageModal({
        title: 'Import CAD Drawing',
        message: `No importable geometry was found. The file may be empty or damaged.\n${ignored ? `\nUnsupported / skipped entities:\n${ignored}` : ''}`,
      });
      return;
    }

    const modal = document.getElementById('dxf-import-modal') as HTMLElement;
    const layersDiv = document.getElementById('dxf-import-layers') as HTMLElement;
    const unitSelect = document.getElementById('dxf-import-unit') as HTMLSelectElement | null;
    const bboxEl = document.getElementById('dxf-import-bbox') as HTMLElement | null;
    const okBtn = document.getElementById('dxf-import-ok') as HTMLButtonElement;
    const cancelBtn = document.getElementById('dxf-import-cancel') as HTMLButtonElement;
    const gapInput = document.getElementById('dxf-import-gap') as HTMLInputElement;
    const gapRow = document.getElementById('dxf-import-gap-row') as HTMLElement;
    const gapHint = document.getElementById('dxf-import-gap-hint') as HTMLElement;
    const refsInput = document.getElementById('dxf-import-refs') as HTMLInputElement;
    const refsRow = document.getElementById('dxf-import-refs-row') as HTMLElement;
    const refsLabel = document.getElementById('dxf-import-refs-label') as HTMLElement;
    const selectedPaths = () => (refsInput.checked ? result.openPaths ?? [] : []);
    const hiddenInput = document.getElementById('dxf-import-hidden') as HTMLInputElement;
    const hiddenRow = document.getElementById('dxf-import-hidden-row') as HTMLElement;
    const hiddenLabel = document.getElementById('dxf-import-hidden-label') as HTMLElement;
    hiddenInput.checked = false;
    hiddenRow.style.display = parsed.hiddenCount ? 'flex' : 'none';
    hiddenLabel.textContent = `Also import hidden objects (${parsed.hiddenCount ?? 0})`;

    const detectedUnit = result.unitName ?? 'mm';
    const detectedScale = result.scale ?? 1000;

    // Configure unit dropdown options
    if (unitSelect) {
      unitSelect.innerHTML = `
        <option value="auto">Auto (${result.unitAssumed ? 'Assumed' : 'Detected'}: ${detectedUnit})</option>
        <option value="mm">Millimeters (mm)</option>
        <option value="in">Inches (in)</option>
        <option value="um">Micrometers (µm)</option>
        <option value="mil">Mils (0.001 in)</option>
      `;
      unitSelect.value = 'auto';
    }

    const computeTotalBbox = (polys: Polygon[]) => {
      if (polys.length === 0) return null;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of polys) {
        const b = polygonBbox(p);
        if (b.minX < minX) minX = b.minX;
        if (b.minY < minY) minY = b.minY;
        if (b.maxX > maxX) maxX = b.maxX;
        if (b.maxY > maxY) maxY = b.maxY;
      }
      return { minX, minY, maxX, maxY };
    };

    const getRatio = (): number => {
      if (!unitSelect || unitSelect.value === 'auto') return 1;
      let targetScale = detectedScale;
      switch (unitSelect.value) {
        case 'mm': targetScale = 1000; break;
        case 'in': targetScale = 25400; break;
        case 'um': targetScale = 1; break;
        case 'mil': targetScale = 25.4; break;
      }
      return targetScale / detectedScale;
    };

    const updateDimensionsText = () => {
      if (!bboxEl) return;
      // Open paths are measured like polygons when they will be imported.
      const b = computeTotalBbox([
        ...result.polygons,
        ...selectedPaths().map((p) => ({ id: '', layer: p.layer, holes: [], outer: p.points.map((v) => ({ ...v, id: '' })) })),
      ]);
      if (!b) {
        bboxEl.textContent = 'Dimensions: 0 × 0 mm';
        return;
      }
      const ratio = getRatio();
      const wMm = Math.abs(b.maxX - b.minX) * ratio / 1000;
      const hMm = Math.abs(b.maxY - b.minY) * ratio / 1000;
      const wIn = wMm / 25.4;
      const hIn = hMm / 25.4;
      bboxEl.textContent = `Dimensions: ${wMm.toFixed(3)} × ${hMm.toFixed(3)} mm (${wIn.toFixed(4)} × ${hIn.toFixed(4)} in)`;
    };

    // A non-empty document is left untouched and the drawing goes into a new one.
    const targetLayers = this.isDocumentEmpty() ? this.history.state.layers : createDefaultState().layers;
    const existingLayers = new Map(targetLayers.map((l) => [l.name, l]));

    // Build layer list
    layersDiv.innerHTML = '';
    const layerLabels = new Map<string, (shapeCount: number, lineCount: number) => void>();
    for (const layer of result.layers) {
      const existing = existingLayers.get(layer.name);
      // An existing document layer keeps its own state, so show what will actually apply.
      const { visible, locked } = existing ?? layer;
      const flags = `${existing ? ' [existing]' : ''}${visible ? '' : ' [hidden]'}${locked ? ' [locked]' : ''}`;

      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:4px 0;border-bottom:1px solid var(--border,#333)';

      // Import checkbox + label
      const importLabel = document.createElement('label');
      importLabel.style.cssText = 'display:flex;align-items:center;gap:6px;cursor:pointer;flex:1;min-width:0';

      const importCb = document.createElement('input');
      importCb.type = 'checkbox';
      importCb.className = 'dxf-import-check';
      importCb.checked = true;
      importCb.value = layer.name;

      const swatch = document.createElement('span');
      swatch.style.cssText = `display:inline-block;width:12px;height:12px;background:${layer.color};border:1px solid #555;border-radius:2px;flex-shrink:0`;

      const nameText = document.createElement('span');
      nameText.translate = false;
      nameText.style.cssText = 'font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
      layerLabels.set(layer.name, (shapeCount, lineCount) => {
        const lines = lineCount > 0 ? ` + ${lineCount} lines` : '';
        nameText.textContent = ` ${layer.name} (${shapeCount} shapes)${lines}${flags}`;
      });

      importLabel.appendChild(importCb);
      importLabel.appendChild(swatch);
      importLabel.appendChild(nameText);

      // Aperture checkbox
      const apertureLabel = document.createElement('label');
      apertureLabel.style.cssText = 'display:flex;align-items:center;gap:4px;cursor:pointer;font-size:11px;color:var(--fg2,#aaa);flex-shrink:0';
      apertureLabel.title = 'Mark as aperture layer (DRC-checked & export target)';

      const apertureCb = document.createElement('input');
      apertureCb.type = 'checkbox';
      apertureCb.className = 'dxf-aperture-check';
      apertureCb.checked = layer.isAperture;
      apertureCb.value = layer.name;

      apertureLabel.appendChild(apertureCb);
      apertureLabel.appendChild(document.createTextNode('Aperture'));

      importCb.addEventListener('change', () => {
        apertureCb.disabled = !importCb.checked;
        row.style.opacity = importCb.checked ? '1' : '0.4';
      });

      row.appendChild(importLabel);
      row.appendChild(apertureLabel);
      layersDiv.appendChild(row);
    }

    // Ignored entity counts
    const note = document.createElement('p');
    note.style.cssText = 'font-size:11px;color:var(--fg2);margin-top:8px';
    layersDiv.appendChild(note);

    const formatIgnoredType = (type: string) => {
      if (type === 'DROPPED_DEGENERATE') return 'degenerate shapes';
      if (type === 'OPEN_PATHS') return 'open line/arc paths';
      if (type === 'LARGE_LINE_GROUPS') return 'large groups of lines not searched for closed shapes';
      if (type === 'REFERENCE_ONLY') return 'outlines of hatches, solids, dimensions and leaders';
      if (type === 'MISSING_BLOCK') return 'references to missing blocks';
      if (type === 'NESTED_TOO_DEEP') return 'blocks nested too deeply or recursively';
      return type;
    };

    /** Pending while the shown result is older than the settings; false if it stayed so. */
    let rebuilding: Promise<boolean> | null = null;
    let settingsChanged = false;
    let closed = false;

    /** Refreshes everything that depends on the imported geometry. */
    const refresh = () => {
      for (const [name, setCount] of layerLabels) {
        setCount(
          result.polygons.filter((p) => p.layer === name).length,
          selectedPaths().filter((p) => p.layer === name).length,
        );
      }
      const pathCount = result.openPaths?.length ?? 0;
      refsRow.style.display = pathCount > 0 ? 'flex' : 'none';
      refsLabel.textContent = `Import ${pathCount} lines as reference lines`;
      const ignored = Object.entries(result.ignoredCounts)
        .map(([type, count]): [string, number] => {
          if (!refsInput.checked) return [type, count];
          if (type === 'OPEN_PATHS' || type === 'REFERENCE_ONLY') return [type, 0];
          if (type === 'DROPPED_DEGENERATE') return [type, count - (result.degenerateAsPaths ?? 0)];
          return [type, count];
        })
        .filter(([, count]) => count > 0);
      let unitWarning = '';
      if (parsed.unitAssumed && (!unitSelect || unitSelect.value === 'auto')) {
        unitWarning = parsed.unitUnsupportedCode !== undefined
          ? `The file's unit code ${parsed.unitUnsupportedCode} is not supported; assumed ${detectedUnit}. Check the unit setting.`
          : `The file does not declare its units; assumed ${detectedUnit}. Check the unit setting.`;
      }
      const ignoredText = ignored.length > 0
        ? 'Ignored: ' + ignored.map(([t, c]) => `${c} ${formatIgnoredType(t)}`).join(', ')
        : '';
      note.textContent = [unitWarning, ignoredText].filter(Boolean).join('\n');
      note.style.whiteSpace = 'pre-line';
      // During a rebuild OK stays usable and waits for it: leaving the gap field by
      // clicking OK starts one, and that click must not be lost.
      okBtn.disabled = !rebuilding
        && result.polygons.length === 0 && !result.annotations?.length && selectedPaths().length === 0;
      updateDimensionsText();
    };

    // The tolerance is entered in drawing millimetres, so it depends on the unit choice.
    const rebuild = () => {
      const minMm = Number(gapInput.min);
      const maxMm = Number(gapInput.max);
      const entered = Number(gapInput.value);
      const gapMm = Number.isFinite(entered) ? Math.min(maxMm, Math.max(minMm, entered)) : minMm;
      gapInput.value = String(gapMm);
      return source.rebuild(Math.round((gapMm * 1000) / getRatio()), hiddenInput.checked);
    };

    // A DXF is rebuilt at once. A DWG is rebuilt by its worker, one request at a
    // time, and only the answer for the latest settings is shown.
    const applyGapTolerance = () => {
      if (rebuilding) {
        settingsChanged = true;
        return;
      }
      settingsChanged = false;
      const first = rebuild();
      if (!(first instanceof Promise)) {
        result = first;
        refresh();
        return;
      }
      okBtn.disabled = false;
      rebuilding = (async () => {
        try {
          let next = await first;
          while (settingsChanged && !closed) {
            settingsChanged = false;
            next = await rebuild();
          }
          result = next;
          return true;
        } catch (e) {
          if (!closed) this.showNotify(`Could not rebuild the drawing: ${e instanceof Error ? e.message : e}`);
          return false;
        } finally {
          rebuilding = null;
          if (!closed) refresh();
        }
      })();
    };

    gapInput.value = String(DEFAULT_GAP_TOLERANCE_UM / 1000);
    gapRow.style.display = source.hasSegments ? 'flex' : 'none';
    gapHint.style.display = source.hasSegments ? '' : 'none';
    gapInput.addEventListener('change', applyGapTolerance);
    refsInput.checked = true;
    refsInput.addEventListener('change', refresh);
    hiddenInput.addEventListener('change', applyGapTolerance);
    unitSelect?.addEventListener('change', applyGapTolerance);
    unitSelect?.addEventListener('change', refresh);
    refresh();

    modal.style.display = '';

    return new Promise<void>((resolve) => {
      const cleanup = () => {
        closed = true;
        modal.style.display = 'none';
        unitSelect?.removeEventListener('change', applyGapTolerance);
        unitSelect?.removeEventListener('change', refresh);
        gapInput.removeEventListener('change', applyGapTolerance);
        refsInput.removeEventListener('change', refresh);
        hiddenInput.removeEventListener('change', applyGapTolerance);
        okBtn.disabled = false;
        cancelBtn.disabled = false;
        okBtn.removeEventListener('click', onOk);
        cancelBtn.removeEventListener('click', onCancel);
      };

      let confirming = false;
      const onOk = async () => {
        if (confirming) return;
        confirming = true;
        // The dialog stays open until the target document is ready.
        okBtn.disabled = true;
        if (rebuilding) {
          const current = await rebuilding;
          if (closed || !current) {
            confirming = false;
            return;
          }
          okBtn.disabled = true;
        }
        cancelBtn.disabled = true;

        const selectedLayers = new Set(
          [...layersDiv.querySelectorAll<HTMLInputElement>('.dxf-import-check:checked')].map((el) => el.value)
        );

        const apertureLayers = new Set(
          [...layersDiv.querySelectorAll<HTMLInputElement>('.dxf-aperture-check:checked')].map((el) => el.value)
        );

        const ratio = getRatio();
        const basePolys = result.polygons.filter((p) => selectedLayers.has(p.layer));

        const selectedAnnotations = (result.annotations ?? []).filter((a) => selectedLayers.has(a.layer));
        const basePaths = selectedPaths().filter((p) => selectedLayers.has(p.layer));
        if (basePolys.length === 0 && selectedAnnotations.length === 0 && basePaths.length === 0) {
          cleanup();
          this.showNotify('Import canceled: Nothing selected to import.');
          resolve();
          return;
        }

        // Scaling down can collapse shapes; their outlines are kept like other degenerate ones.
        const scaled = normalizeKeepingOutlines(ratio === 1
          ? []
          : basePolys.map((p) => ({
              ...p,
              outer: p.outer.map((v) => ({ ...v, x: Math.round(v.x * ratio), y: Math.round(v.y * ratio) })),
              holes: p.holes.map((h) => h.map((v) => ({ ...v, x: Math.round(v.x * ratio), y: Math.round(v.y * ratio) }))),
            })));
        const polygonsToImport = ratio === 1 ? basePolys : scaled.polygons;

        let newDocName: string | null = null;
        try {
          newDocName = await this.prepareImportTarget(fileName);
        } catch (e) {
          console.error('Failed to prepare the import target document:', e);
          this.showNotify(`Import failed: ${e instanceof Error ? e.message : e}`);
        }
        cleanup();
        if (newDocName === null) {
          resolve();
          return;
        }

        // Determine new layers to create in document
        const state = this.history.state;
        const currentExisting = new Set(state.layers.map((l) => l.name));
        const newLayersToCreate: Layer[] = [];

        for (const layer of result.layers) {
          if (selectedLayers.has(layer.name) && !currentExisting.has(layer.name)) {
            newLayersToCreate.push({
              ...layer,
              isAperture: apertureLayers.has(layer.name),
            });
          }
        }

        // Text entities (MTEXT / TEXT) become annotations, scaled like the geometry.
        const knownLayers = new Set([...currentExisting, ...newLayersToCreate.map((l) => l.name)]);
        const annotationsToImport = selectedAnnotations
          .map((a) => ({
            ...a,
            layer: knownLayers.has(a.layer) ? a.layer : state.activeLayerName,
            origin: { x: Math.round(a.origin.x * ratio), y: Math.round(a.origin.y * ratio) },
            heightUm: Math.max(1, Math.round(a.heightUm * ratio)),
          }));

        const toReference = (p: OpenPath, factor: number) => ({
          id: newId(),
          layer: knownLayers.has(p.layer) ? p.layer : state.activeLayerName,
          points: dedupePoints(p.points.map((v) => ({ x: Math.round(v.x * factor), y: Math.round(v.y * factor) }))),
        });
        const scaledPaths = basePaths.map((p) => toReference(p, ratio));
        const referencesToImport = [
          ...scaledPaths.filter((r) => r.points.length >= 2),
          // Already in document units.
          ...(refsInput.checked ? scaled.paths.map((p) => toReference(p, 1)) : []),
        ];
        const collapsedLines = scaledPaths.filter((r) => r.points.length < 2).length;

        // Newly imported reference lines must be visible.
        if (referencesToImport.length > 0) this.history.state.showReferences = true;
        this.history.execute(new ImportBatchCommand(
          newLayersToCreate, polygonsToImport, annotationsToImport, referencesToImport,
        ));
        markDirty();
        this.fitToContent();

        const dropped = (result.ignoredCounts['DROPPED_DEGENERATE'] ?? 0) + scaled.degenerateCount -
          (refsInput.checked ? (result.degenerateAsPaths ?? 0) + scaled.degenerateAsPaths : 0);
        const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
        let msg = `Imported ${plural(polygonsToImport.length, 'shape', 'shapes')}` +
          (annotationsToImport.length > 0 ? ` and ${plural(annotationsToImport.length, 'text note', 'text notes')}` : '') +
          (referencesToImport.length > 0 ? ` and ${referencesToImport.length} reference lines` : '') +
          ` across ${plural(selectedLayers.size, 'layer', 'layers')}.`;
        const imported = this.history.state.layers.filter((l) => selectedLayers.has(l.name));
        const hidden = imported.filter((l) => !l.visible).length;
        const locked = imported.filter((l) => l.locked).length;
        if (hidden > 0 || locked > 0) {
          msg += ` Hidden layers: ${hidden}, locked layers: ${locked} (change in the Layers panel).`;
        }
        if (dropped) {
          msg += ` (${dropped} degenerate shapes skipped)`;
        }
        if (collapsedLines > 0) {
          msg += ` (${collapsedLines} lines too small at this scale skipped)`;
        }
        if (newDocName) {
          msg += ` Opened as new document "${newDocName}".`;
        }
        this.showNotify(msg);
        resolve();
      };

      const onCancel = () => {
        cleanup();
        resolve();
      };

      okBtn.addEventListener('click', onOk);
      cancelBtn.addEventListener('click', onCancel);
    });
  }

  private panToWorld(wx: number, wy: number): void {
    const state = this.history.state;
    state.panX = Math.round(this.canvas.clientWidth / 2 - wx * state.zoom);
    state.panY = Math.round(this.canvas.clientHeight / 2 - wy * state.zoom);
    this.requestRender();
  }

  private setDefaultEmptyView(): void {
    const RULER = 24;
    const viewW = this.canvas.clientWidth - RULER;
    const viewH = this.canvas.clientHeight - RULER;
    const TARGET_UM_X = 100_000; // 100 mm
    const TARGET_UM_Y = 70_000;  // 70 mm
    const zoomX = viewW / TARGET_UM_X;
    const zoomY = viewH / TARGET_UM_Y;
    this.setZoom(Math.min(zoomX, zoomY));
    const state = this.history.state;
    state.panX = Math.round(RULER + 20);
    state.panY = Math.round(RULER + viewH / 2);
  }

  fitToContent(): void {
    const state = this.history.state;
    const RULER = 24;
    const viewW = this.canvas.clientWidth - RULER;
    const viewH = this.canvas.clientHeight - RULER;

    if (this.isDocumentEmpty()) {
      this.setDefaultEmptyView();
      this.requestRender();
      return;
    }

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const expandBbox = (x: number, y: number) => {
      if (x < minX) minX = x; if (y < minY) minY = y;
      if (x > maxX) maxX = x; if (y > maxY) maxY = y;
    };
    for (const s of state.shapes) {
      const bb = polygonBbox(s);
      expandBbox(bb.minX, bb.minY);
      expandBbox(bb.maxX, bb.maxY);
    }
    for (const d of state.dimensions) {
      const { p1, p2 } = resolveDimension(d, state.shapes);
      expandBbox(p1.x, p1.y);
      expandBbox(p2.x, p2.y);
    }
    for (const a of state.annotations) {
      expandBbox(a.origin.x, a.origin.y);
    }
    for (const r of visibleReferences(state)) {
      const bb = referenceBbox(r);
      expandBbox(bb.minX, bb.minY);
      expandBbox(bb.maxX, bb.maxY);
    }
    // Only hidden reference lines: there is nothing to fit.
    if (minX === Infinity) {
      this.setDefaultEmptyView();
      this.requestRender();
      return;
    }

    const contentW = maxX - minX || 1;
    const contentH = maxY - minY || 1;
    const z = Math.min(viewW / (contentW * 1.2), viewH / (contentH * 1.2), 50);
    this.setZoom(z);
    // setZoom may clamp the requested zoom; centre using the value actually
    // applied so content stays centred even at the zoom limits.
    const appliedZoom = state.zoom;
    state.panX = Math.round(RULER + viewW / 2 - ((minX + maxX) / 2) * appliedZoom);
    state.panY = Math.round(RULER + viewH / 2 - ((minY + maxY) / 2) * appliedZoom);
    this.requestRender();
  }

  private zoomStep(dir: 1 | -1): void {
    const state = this.history.state;
    const cx = this.canvas.clientWidth / 2;
    const cy = this.canvas.clientHeight / 2;
    this.setZoom(state.zoom * (dir > 0 ? 1.25 : 1 / 1.25), cx, cy);
    this.requestRender();
  }

  private resetZoom(): void {
    if (this.isDocumentEmpty()) {
      this.setDefaultEmptyView();
    } else {
      this.fitToContent();
    }
    this.requestRender();
  }

  exportDxf(): void {
    const state = this.history.state;
    const hasAnnotations = state.annotations.some((a) => a.text.trim().length > 0);
    if (state.shapes.length === 0 && !hasAnnotations) {
      void this.showMessageModal({ title: 'Export', message: 'Nothing to export.' });
      return;
    }
    if (state.shapes.length > 0) {
      const apertureNames = new Set(state.layers.filter((l) => l.isAperture).map((l) => l.name));
      if (!state.shapes.some((s) => apertureNames.has(s.layer)) && !hasAnnotations) {
        void this.showMessageModal({ title: 'Export', message: 'No shapes to export. Mark at least one layer as aperture using the "A" button in the Layers panel.' });
        return;
      }
    }
    // For default names (e.g. Untitled), use the configured default filename
    const isUntitled = !this.currentDocName || /^Untitled( \d+)?$/.test(this.currentDocName);
    const namePrefix = isUntitled ? (config.defaultFilename || 'screen-plate') : this.currentDocName;
    const filename = `${namePrefix}.dxf`;
    downloadDxf(state.shapes, state.layers, state.annotations, state.dimensions, filename, state.displayUnit);
  }

  async exportPdf(): Promise<void> {
    const before = this.history.state;
    const hasContent = before.shapes.length > 0 || before.dimensions.length > 0 || before.references.length > 0
      || before.annotations.some((a) => a.text.trim().length > 0);
    if (!hasContent) {
      await this.showMessageModal({ title: 'Export PDF', message: 'Nothing to export.' });
      return;
    }
    const prefs = await loadPrefs();
    const settings = await showPdfModal(prefs.pdfExport, before.references.length > 0);
    if (!settings) return;
    void savePrefs({ pdfExport: settings });

    const state = this.history.state;
    // For default names (e.g. Untitled), use the configured default filename
    const isUntitled = !this.currentDocName || /^Untitled( \d+)?$/.test(this.currentDocName);
    const namePrefix = isUntitled ? (config.defaultFilename || 'screen-plate') : this.currentDocName;

    // jsPDF and its dependencies are loaded only when a PDF is exported, and only the part
    // needed for the chosen type.
    try {
      if (settings.type === 'artwork') {
        const { buildArtworkPdf } = await import('../pdf/artwork');
        const result = buildArtworkPdf(state, settings);
        if ('pdf' in result) {
          result.pdf.save(`${namePrefix}-artwork.pdf`);
          return;
        }
        const size = (um: number) => UnitConverter.formatOutput(um, state.displayUnit, true);
        await this.showMessageModal({
          title: 'Export PDF',
          message: result.error === 'empty'
            ? 'No visible shapes on aperture layers. Mark at least one layer as aperture using the "A" button in the Layers panel.'
            : `The apertures (${size(result.widthUm)} \u00d7 ${size(result.heightUm)}) do not fit the paper at 1:1.`,
        });
        return;
      }

      const { downloadPdf } = await import('../pdf/exporter');
      const unsupported = await downloadPdf(state, this.currentDocName, `${namePrefix}.pdf`, config.appName, settings);
      if (!unsupported) {
        await this.showMessageModal({ title: 'Export PDF', message: 'No visible content to export. Make at least one layer visible.' });
      } else if (unsupported.length > 0) {
        this.showNotify(`PDF exported, but these characters may not render: ${unsupported.slice(0, 10).join(' ')}`);
      }
    } catch (e) {
      console.error('PDF export failed:', e);
      await this.showMessageModal({
        title: 'Export PDF',
        message: 'The PDF could not be created. If this keeps happening, check your connection and reload the page.',
      });
    }
  }

  private showMessageModal(opts: MessageModalOptions): Promise<boolean> {
    return showMessageModalImpl(opts);
  }

  private async showDuplicateModal(): Promise<{ nx: number; ny: number; pitchX: number; pitchY: number } | null> {
    const result = await showDuplicateModalImpl({
      countX: this.duplicateCountX,
      countY: this.duplicateCountY,
      pitchX: this.duplicatePitchX,
      pitchY: this.duplicatePitchY,
      unit: this.history.state.displayUnit,
    });
    if (result) {
      this.duplicateCountX = result.nx;
      this.duplicateCountY = result.ny;
      this.duplicatePitchX = result.pitchX;
      this.duplicatePitchY = result.pitchY;
    }
    return result;
  }

  // ─── Document management ────────────────────────────────────────────────────

  async openDoc(id: string): Promise<void> {
    if (this.currentDocId && this.currentDocId !== id && getIsDirty()) {
      // Re-save until the state stops changing during the awaited save, so no edit is lost
      try {
        let saved: AppState;
        do {
          saved = this.history.state;
          await saveDoc(this.currentDocId, saved);
        } while (saved !== this.history.state);
      } catch (e) {
        console.error('Failed to auto-save current document before switching:', e);
        this.showNotify('Could not save the current document. Document switch canceled to avoid data loss.');
        return;
      }
    }
    const stateBeforeLoad = this.history.state;
    let loaded: Awaited<ReturnType<typeof loadDocWithStats>>;
    try {
      loaded = await loadDocWithStats(id);
    } catch (e) {
      if (!(e instanceof NewerSchemaError)) throw e;
      await this.showMessageModal({ title: 'Open', message: e.message });
      return;
    }
    if (!loaded) return;
    const state = loaded.state;
    if (this.currentDocId && this.currentDocId !== id && this.history.state !== stateBeforeLoad) {
      // Edited while loading: persist those edits before they are discarded
      try {
        await saveDoc(this.currentDocId, this.history.state);
      } catch (e) {
        console.error('Failed to save edits made while switching documents:', e);
        this.showNotify('Could not save the current document. Document switch canceled to avoid data loss.');
        return;
      }
    }
    this.cancelDiffMode();
    this.activeTool.cancel();
    this.isPanning = false;
    this.mouseDownOnCanvas = false;
    setAutosavePaused(false);
    // A stored document carries the tool it was saved with; the tool in use stays active.
    const toolInUse = this.history.state.activeTool;
    // Snap always starts on: a stored "off" would keep the snap markers hidden after a reload.
    state.snapEnabled = true;
    this.history.loadState(state);
    this.setTool(toolInUse);
    const s = this.history.state;
    s.gridSize = computeNiceGridSize(s.zoom);
    if (this.isDocumentEmpty()) {
      this.setDefaultEmptyView();
    }
    this.currentDocId = id;
    const docs = await listDocs();
    const meta = docs.find((d) => d.id === id);
    this.currentDocName = meta?.name ?? '';
    await setCurrentDocId(id);
    this.updateDocNameLabel();
    this.updateUnitUI();
    this.requestRender();
    if (loaded.droppedShapes > 0) {
      this.showNotify(`${loaded.droppedShapes} damaged shape(s) in this document could not be loaded.`);
    }
  }

  async newDoc(): Promise<void> {
    const docs = await listDocs();
    const name = uniqueUntitledName(docs);
    const meta = await createDoc(name);
    await this.openDoc(meta.id);
  }

  private updateDocNameLabel(): void {
    const el = document.getElementById('doc-name-label');
    if (!el) return;
    const docName = this.currentDocName || 'Untitled';
    el.textContent = docName;
    el.title = 'Click to rename';
    el.onclick = () => this.startInlineRename(el);

    // Update the browser tab title (document.title) using the configured template
    const appName = config.appName || 'StencilDesigner3';
    document.title = config.tabTitleTemplate
      ? config.tabTitleTemplate.replace('{docName}', docName).replace('{appName}', appName)
      : `${docName} - ${appName}`;
  }

  private startInlineRename(el: HTMLElement): void {
    if (!this.currentDocId) return;
    const current = this.currentDocName || 'Untitled';

    const input = document.createElement('input');
    input.type = 'text';
    input.value = current;
    input.className = 'doc-name-input';
    el.replaceWith(input);
    input.select();

    const commit = async () => {
      const newName = input.value.trim();
      const id = this.currentDocId;
      const span = document.createElement('span');
      span.id = 'doc-name-label';
      span.className = 'doc-name-label';
      span.translate = false;
      input.replaceWith(span);
      if (newName && newName !== current && id) {
        await renameDoc(id, newName);
        this.currentDocName = newName;
      }
      this.updateDocNameLabel();
    };

    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      if (e.key === 'Escape') { input.value = current; input.blur(); }
    });
  }

  private showStorageFullBanner(msg: string): void {
    const footer = document.getElementById('footer');
    if (!footer) return;
    let banner = document.getElementById('storage-full-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'storage-full-banner';
      banner.className = 'storage-banner';
      footer.prepend(banner);
    }
    banner.textContent = '⚠ ' + msg;
    if (this.storageBannerTimer !== null) clearTimeout(this.storageBannerTimer);
    this.storageBannerTimer = setTimeout(() => {
      banner?.remove();
      this.storageBannerTimer = null;
    }, 10000);
  }

  private importProjectFile(file: File): Promise<void> {
    return importProjectFileImpl(file, (id) => this.openDoc(id));
  }

  private showFileManager(): Promise<void> {
    return showFileManagerImpl({
      getCurrentDocId: () => this.currentDocId,
      setCurrentDocId: async (id) => { this.currentDocId = id; await setCurrentDocId(id); },
      openDoc: (id) => this.openDoc(id),
      setCurrentDocName: (name) => { this.currentDocName = name; },
      updateDocNameLabel: () => this.updateDocNameLabel(),
    });
  }

  /** For E2E tests: delete all docs and create a fresh Untitled. */
  async resetForTests(): Promise<void> {
    this.cancelDiffMode();
    const docs = await listDocs();
    await Promise.all(docs.map((d) => deleteDoc(d.id)));
    await setCurrentDocId(null);
    await this.newDoc();
  }

  async clearCurrentDoc(): Promise<void> {
    const ok = await this.showMessageModal({ title: 'Reset Document', message: 'Are you sure you want to reset this document? This will permanently delete all shapes, custom layers, and history. This action cannot be undone.', okText: 'Reset', cancelText: 'Cancel', danger: true });
    if (!ok) return;
    this.cancelDiffMode();
    const prev = this.history.state;
    this.history.loadState(createDefaultState());
    // Preserve display unit and snap preference from the current session
    this.history.state.displayUnit = prev.displayUnit;
    this.history.state.snapEnabled = prev.snapEnabled;
    this.setTool(prev.activeTool);
    markDirty();
    this.requestRender();
  }

  toggleTheme(): void {
    this.isDark = !this.isDark;
    this.renderer.setTheme(this.isDark);
    document.body.classList.toggle('light', !this.isDark);
    this.updateThemeButton();
    this.requestRender();
  }

  private updateThemeButton(): void {
    const icon = document.getElementById('theme-icon');
    const label = document.getElementById('theme-label');
    const MOON = '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
    const SUN = '<circle cx="12" cy="12" r="5"/>' +
      '<line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/>' +
      '<line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/>' +
      '<line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/>' +
      '<line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>';
    if (icon) icon.innerHTML = this.isDark ? MOON : SUN;
    if (label) label.textContent = this.isDark ? 'Dark' : 'Light';
  }

  toggleSnap(): void {
    const state = this.history.state;
    state.snapEnabled = !state.snapEnabled;
    const btn = document.getElementById('btn-snap');
    if (btn) btn.classList.toggle('active', state.snapEnabled);
    this.showNotify(state.snapEnabled ? 'Snap is on.' : 'Snap is off. Press S or F9 to turn it on.');
    this.requestRender();
  }

  // ─── Layer panel ────────────────────────────────────────────────────────────

  private get layerPanelDeps(): LayerPanelDeps {
    return { history: this.history, requestRender: () => this.requestRender(), notify: (msg) => this.showNotify(msg) };
  }

  private renderLayerPanel(state: AppState): void {
    renderLayerPanelImpl(this.layerPanelDeps, state);
  }

  private addLayer(): Promise<void> {
    return addLayerImpl(this.layerPanelDeps);
  }

  private moveSelectedToActiveLayer(): void {
    moveSelectedToActiveLayerImpl(this.layerPanelDeps);
  }

  // ─── Notification ────────────────────────────────────────────────────────────

  private notifyTimer: ReturnType<typeof setTimeout> | null = null;

  private showNotify(msg: string): void {
    const notice = document.getElementById('footer-notice');
    if (!notice) return;
    notice.textContent = msg;
    notice.title = msg; // the footer may cut off a long message
    if (this.notifyTimer !== null) clearTimeout(this.notifyTimer);
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      notice.textContent = '';
      notice.title = '';
    }, NOTICE_MS);
  }

  // ─── Right panel ────────────────────────────────────────────────────────────

  private get panelDeps() {
    return {
      getActiveTool: () => this.activeTool,
      getDrcErrors: () => this.drcErrors,
      getDiffStep: () => this.diffStep,
      panToWorld: (x: number, y: number) => this.panToWorld(x, y),
    };
  }

  private updateFooter(state: AppState): void {
    updateFooterImpl(state, this.panelDeps);
  }

  private updateRightPanel(state: AppState): void {
    updateRightPanelImpl(state, {
      ...this.panelDeps,
      renderLayerPanel: (s) => this.renderLayerPanel(s),
    });
  }

  toggleUnit(): void {
    const state = this.history.state;
    state.displayUnit = state.displayUnit === 'mm' ? 'um' : 'mm';
    this.updateUnitUI();
    markDirty();
    this.requestRender();
  }

  private updateUnitUI(): void {
    updateUnitUIImpl(this.history.state, {
      getActiveTool: () => this.activeTool,
      textCapHeightUm: this.textCapHeightUm,
      textLetterSpacingUm: this.textLetterSpacingUm,
      annotationHeightUm: this.annotationHeightUm,
      filletRadius: this.filletRadius,
      drcMinApertureUm: this.drcConfig.minApertureUm,
      drcMinSpacingUm: this.drcConfig.minSpacingUm,
      drcMinAreaUm2: this.drcConfig.minAreaUm2,
      duplicatePitchX: this.duplicatePitchX,
      duplicatePitchY: this.duplicatePitchY,
      refreshRightPanel: () => this.updateRightPanel(this.history.state),
    });
  }

  private updateUndoButtons(): void {
    const undoBtn = document.getElementById('btn-undo') as HTMLButtonElement | null;
    const redoBtn = document.getElementById('btn-redo') as HTMLButtonElement | null;
    if (undoBtn) undoBtn.disabled = !this.history.canUndo();
    if (redoBtn) redoBtn.disabled = !this.history.canRedo();
  }

  destroy(): void {
    this.stopAutosave?.();
    if (this.animFrame !== null) cancelAnimationFrame(this.animFrame);
  }

  toggleHelpModal(): void {
    const modal = document.getElementById('shortcut-modal');
    if (!modal) return;
    if (modal.style.display === 'none') {
      modal.style.display = 'flex';
    } else {
      modal.style.display = 'none';
    }
  }

  closeHelpModal(): void {
    const modal = document.getElementById('shortcut-modal');
    if (modal) modal.style.display = 'none';
  }
}

