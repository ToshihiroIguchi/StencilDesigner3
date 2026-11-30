import type { AppState, Point } from '../types';
import { BaseTool, type ToolContext } from './base';
import type { MeasureOverlay } from '../canvas/renderer';
import { constrainAngle } from '../core/geometry';

export class MeasureTool extends BaseTool {
  private p1: Point | null = null;
  /** Fixed end point; null while the end still follows the cursor. */
  private p2: Point | null = null;

  private static readonly ANGLE_SNAP_DEG = 45;

  constructor(ctx: ToolContext) {
    super(ctx);
  }

  /** First click starts a measurement, the second fixes it, the third starts over. */
  onMouseDown(worldPt: Point, _canvasPt: Point, shift: boolean, _state: AppState): void {
    if (this.p1 && !this.p2) {
      this.p2 = this.resolveEnd(this.ctx.getSnap(worldPt).point, shift);
    } else {
      this.p1 = this.ctx.getSnap(worldPt).point;
      this.p2 = null;
    }
    this.ctx.requestRender();
  }

  onMouseMove(worldPt: Point, _canvasPt: Point, shift: boolean, _state: AppState): void {
    const s = this.ctx.getSnap(worldPt);
    this.snap = this.p2 ? s : { ...s, point: this.resolveEnd(s.point, shift) };
    this.ctx.requestRender();
  }

  onMouseUp(_worldPt: Point, _canvasPt: Point, _shift: boolean, _state: AppState): void {}

  getMeasureOverlay(): MeasureOverlay | null {
    if (!this.p1) return null;
    const end = this.p2 ?? this.snap?.point;
    return end ? { p1: this.p1, p2: end } : null;
  }

  getP1(): Point | null { return this.p1; }

  override cancel(): void {
    this.p1 = null;
    this.p2 = null;
    super.cancel();
  }

  private resolveEnd(pt: Point, shift: boolean): Point {
    return shift && this.p1 ? constrainAngle(this.p1, pt, MeasureTool.ANGLE_SNAP_DEG) : pt;
  }
}
