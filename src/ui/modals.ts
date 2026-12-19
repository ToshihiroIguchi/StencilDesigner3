import { UnitConverter } from '../core/format';
import type { PdfSettings } from '../pdf/settings';

type Unit = 'mm' | 'um';

/** Maximum number of grid cells ((nx+1)*(ny+1)) accepted by the duplicate modal. */
export const MAX_DUPLICATE_GRID = 10000;

/** True while an IME composition is in progress (Enter then confirms the composition, not the dialog). */
function isComposingKey(e: KeyboardEvent): boolean {
  return e.isComposing || e.keyCode === 229;
}

/** True when Enter was pressed on a button other than `okBtn` (it should activate that button instead). */
function isOtherButton(e: KeyboardEvent, okBtn: HTMLElement): boolean {
  const t = e.target;
  return t instanceof HTMLButtonElement && t !== okBtn;
}

/** Open modals keyed by element id, so a second call returns the pending promise instead of stacking listeners. */
const pendingModals = new Map<string, Promise<unknown>>();

function guardSingle<T>(id: string, create: () => Promise<T>): Promise<T> {
  const existing = pendingModals.get(id);
  if (existing) return existing as Promise<T>;
  const p = create().finally(() => { pendingModals.delete(id); });
  pendingModals.set(id, p);
  return p;
}

export interface MessageModalOptions {
  title: string;
  message: string;
  okText?: string;
  cancelText?: string;
  danger?: boolean;
}

export function showMessageModal(opts: MessageModalOptions): Promise<boolean> {
  return guardSingle('message-modal', () => new Promise<boolean>((resolve) => {
    const modal = document.getElementById('message-modal') as HTMLElement;
    const titleEl = document.getElementById('message-modal-title') as HTMLElement;
    const msgEl = document.getElementById('message-modal-msg') as HTMLElement;
    const okBtn = document.getElementById('message-modal-ok') as HTMLButtonElement;
    const cancelBtn = document.getElementById('message-modal-cancel') as HTMLButtonElement;
    titleEl.textContent = opts.title;
    msgEl.textContent = opts.message;
    okBtn.textContent = opts.okText ?? 'OK';
    okBtn.style.color = opts.danger ? 'var(--danger)' : '';
    if (opts.cancelText) {
      cancelBtn.textContent = opts.cancelText;
      cancelBtn.style.display = '';
    } else {
      cancelBtn.style.display = 'none';
    }
    modal.style.display = '';
    okBtn.focus();
    const close = (result: boolean) => {
      modal.style.display = 'none';
      cancelBtn.style.display = 'none';
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      modal.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onOk = () => close(true);
    const onCancel = () => close(false);
    const onKey = (e: KeyboardEvent) => {
      if (isComposingKey(e)) return;
      if (e.key === 'Enter') {
        if (isOtherButton(e, okBtn)) return;
        close(true);
      }
      if (e.key === 'Escape') close(opts.cancelText ? false : true);
    };
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    modal.addEventListener('keydown', onKey);
  }));
}

export interface InputModalOptions {
  title: string;
  label?: string;
  defaultValue?: string;
  okText?: string;
}

export function showInputModal(opts: InputModalOptions): Promise<string | null> {
  return guardSingle('input-modal', () => new Promise<string | null>((resolve) => {
    const modal = document.getElementById('input-modal') as HTMLElement;
    const titleEl = document.getElementById('input-modal-title') as HTMLElement;
    const labelEl = document.getElementById('input-modal-label') as HTMLElement;
    const field = document.getElementById('input-modal-field') as HTMLInputElement;
    const okBtn = document.getElementById('input-modal-ok') as HTMLButtonElement;
    const cancelBtn = document.getElementById('input-modal-cancel') as HTMLButtonElement;
    titleEl.textContent = opts.title;
    labelEl.textContent = opts.label ?? '';
    labelEl.style.display = opts.label ? '' : 'none';
    field.value = opts.defaultValue ?? '';
    okBtn.textContent = opts.okText ?? 'OK';
    modal.style.display = '';
    field.focus();
    field.select();
    const close = (result: string | null) => {
      modal.style.display = 'none';
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      field.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onOk = () => close(field.value.trim() || null);
    const onCancel = () => close(null);
    const onKey = (e: KeyboardEvent) => {
      if (isComposingKey(e)) return;
      if (e.key === 'Enter') close(field.value.trim() || null);
      if (e.key === 'Escape') close(null);
    };
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    field.addEventListener('keydown', onKey);
  }));
}

export interface DuplicateModalInitial {
  countX: number;
  countY: number;
  pitchX: number;
  pitchY: number;
  unit: Unit;
}

export interface DuplicateModalResult {
  nx: number;
  ny: number;
  pitchX: number;
  pitchY: number;
}

export function showDuplicateModal(
  initial: DuplicateModalInitial,
): Promise<DuplicateModalResult | null> {
  return guardSingle('duplicate-modal', () => new Promise<DuplicateModalResult | null>((resolve) => {
    const modal = document.getElementById('duplicate-modal') as HTMLElement;
    const nxInput = document.getElementById('duplicate-modal-nx') as HTMLInputElement;
    const nyInput = document.getElementById('duplicate-modal-ny') as HTMLInputElement;
    const pxInput = document.getElementById('duplicate-modal-px') as HTMLInputElement;
    const pyInput = document.getElementById('duplicate-modal-py') as HTMLInputElement;
    const okBtn = document.getElementById('duplicate-modal-ok') as HTMLButtonElement;
    const cancelBtn = document.getElementById('duplicate-modal-cancel') as HTMLButtonElement;
    const { unit } = initial;
    nxInput.value = String(Math.max(0, initial.countX));
    nyInput.value = String(Math.max(0, initial.countY));
    pxInput.value = UnitConverter.formatOutput(initial.pitchX, unit);
    pyInput.value = UnitConverter.formatOutput(initial.pitchY, unit);
    let errEl = modal.querySelector<HTMLElement>('.duplicate-modal-error');
    if (!errEl) {
      errEl = document.createElement('div');
      errEl.className = 'duplicate-modal-error';
      errEl.style.cssText = 'color:var(--danger);font-size:12px;margin-top:8px';
      modal.querySelector('.modal-box')?.appendChild(errEl);
    }
    const errorEl = errEl;
    errorEl.textContent = '';
    modal.style.display = '';
    nxInput.focus();
    nxInput.select();
    const close = (result: DuplicateModalResult | null) => {
      modal.style.display = 'none';
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      modal.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onOk = () => {
      const nx = parseInt(nxInput.value, 10);
      const ny = parseInt(nyInput.value, 10);
      const pitchX = UnitConverter.parseInput(pxInput.value, unit);
      const pitchY = UnitConverter.parseInput(pyInput.value, unit);
      const whole = /^\s*\d+\s*$/;
      if (!whole.test(nxInput.value) || !whole.test(nyInput.value)) {
        errorEl.textContent = 'Copy counts must be whole numbers (0 or more).';
        return;
      }
      if (nx === 0 && ny === 0) {
        errorEl.textContent = 'Enter at least one copy in X or Y.';
        return;
      }
      if ((nx + 1) * (ny + 1) > MAX_DUPLICATE_GRID) {
        errorEl.textContent = `Too many copies: the grid may contain at most ${MAX_DUPLICATE_GRID} cells.`;
        return;
      }
      close({ nx, ny, pitchX, pitchY });
    };
    const onCancel = () => close(null);
    const onKey = (e: KeyboardEvent) => {
      if (isComposingKey(e)) return;
      if (e.key === 'Enter') {
        if (isOtherButton(e, okBtn)) return;
        onOk();
      }
      if (e.key === 'Escape') close(null);
    };
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    modal.addEventListener('keydown', onKey);
  }));
}

/** Asks how to export the PDF. Resolves to null when cancelled. */
export function showPdfModal(initial: PdfSettings, hasReferences: boolean): Promise<PdfSettings | null> {
  return guardSingle('pdf-modal', () => new Promise<PdfSettings | null>((resolve) => {
    const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
    const modal = byId('pdf-modal');
    const type = byId<HTMLSelectElement>('pdf-modal-type');
    const paper = byId<HTMLSelectElement>('pdf-modal-paper');
    const color = byId<HTMLSelectElement>('pdf-modal-color');
    const refs = byId<HTMLInputElement>('pdf-modal-refs');
    const negative = byId<HTMLInputElement>('pdf-modal-negative');
    const mirror = byId<HTMLInputElement>('pdf-modal-mirror');
    const okBtn = byId<HTMLButtonElement>('pdf-modal-ok');
    const cancelBtn = byId<HTMLButtonElement>('pdf-modal-cancel');

    type.value = initial.type;
    paper.value = initial.paper;
    color.value = initial.colorMode;
    refs.checked = hasReferences && initial.includeReferences;
    refs.disabled = !hasReferences;
    negative.checked = initial.negative;
    mirror.checked = initial.mirror;

    // Show only the options that apply to the chosen output.
    const showOptions = () => {
      modal.querySelectorAll<HTMLElement>('[data-pdf-type]').forEach((el) => {
        el.hidden = el.dataset.pdfType !== type.value;
      });
    };
    showOptions();
    modal.style.display = '';
    okBtn.focus();

    const close = (result: PdfSettings | null) => {
      modal.style.display = 'none';
      type.removeEventListener('change', showOptions);
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      modal.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onOk = () => close({
      type: type.value as PdfSettings['type'],
      paper: paper.value as PdfSettings['paper'],
      colorMode: color.value as PdfSettings['colorMode'],
      // A document without reference lines keeps the remembered choice.
      includeReferences: hasReferences ? refs.checked : initial.includeReferences,
      negative: negative.checked,
      mirror: mirror.checked,
    });
    const onCancel = () => close(null);
    const onKey = (e: KeyboardEvent) => {
      if (isComposingKey(e)) return;
      if (e.key === 'Enter') {
        if (isOtherButton(e, okBtn)) return;
        e.preventDefault();
        onOk();
      }
      if (e.key === 'Escape') close(null);
    };
    type.addEventListener('change', showOptions);
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    modal.addEventListener('keydown', onKey);
  }));
}
