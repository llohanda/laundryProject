// Drag and drop with Pointer Events (GDD 3.1, 6.3), not the HTML5 drag API.
// Drop targets are elements with data-drop="hamper|floor|drum|bag:N|dryer|rack". Coordinates are
// converted into the 360 x 640 design stage, which GameFrame scales to fit.
// A quick side-to-side wiggle while carrying an item is a shake (GDD 6.6, winter levels).
import { useCallback, useEffect, useRef, useState, type DragEvent as ReactDragEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { InstanceId, PlaceTo } from '../engine';
import { DESIGN_WIDTH } from './GameFrame';

export interface Point { x: number; y: number; }
export interface DragState { id: InstanceId; size: number; at: Point; shaking: boolean; }   // `at` = pointer, stage coords

export interface DropInfo {
  id: InstanceId;
  to: PlaceTo;
  /** Pointer position inside the drop target, in stage px. */
  local: Point;
}

const DRAG_THRESHOLD_PX = 6;

/** GDD 6.6: at least 3 horizontal reversals, each swing at least 24 stage px, within 600 ms. */
export const SHAKE = { reversals: 3, swingPx: 24, windowMs: 600 } as const;

/**
 * Feeds pointer samples (stage x, ms) and reports a shake once. A reversal counts when the pointer
 * turns back after travelling at least `swingPx` from the last turning point.
 */
export class ShakeDetector {
  private dir = 0;
  private turnX: number | null = null;
  private extremeX = 0;
  private turns: number[] = [];
  done = false;

  feed(x: number, t: number): boolean {
    if (this.done) return false;
    if (this.turnX === null) {
      this.turnX = x;
      this.extremeX = x;
      return false;
    }
    const d = Math.sign(x - this.extremeX);
    if (d !== 0 && d === this.dir) {
      this.extremeX = x;
    } else if (d !== 0) {
      // The pointer turned around at extremeX: was the swing that just ended long enough?
      if (this.dir !== 0 && Math.abs(this.extremeX - this.turnX) >= SHAKE.swingPx) {
        this.turns = [...this.turns.filter((tt) => t - tt <= SHAKE.windowMs), t];
        if (this.turns.length >= SHAKE.reversals) {
          this.done = true;
          return true;
        }
      }
      if (this.dir !== 0) this.turnX = this.extremeX;
      this.dir = d;
      this.extremeX = x;
    }
    return false;
  }
}

function stageOf(el: Element) {
  const stage = el.closest('.stage');
  if (!stage) throw new Error('item is not inside the game stage');
  const rect = stage.getBoundingClientRect();
  return { rect, scale: rect.width / DESIGN_WIDTH };
}

/** Pointer position relative to `el`, in stage px. */
export function localPoint(el: Element, clientX: number, clientY: number): Point {
  const { scale } = stageOf(el);
  const r = el.getBoundingClientRect();
  return { x: (clientX - r.left) / scale, y: (clientY - r.top) / scale };
}

export function useItemDrag(onDrop: (drop: DropInfo) => void, enabled: boolean, onShake?: (id: InstanceId) => void) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragging = useRef(false);
  const suppressClick = useRef(false);
  const stop = useRef<(() => void) | null>(null);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;
  const onShakeRef = useRef(onShake);
  onShakeRef.current = onShake;

  const toStage = (el: Element, clientX: number, clientY: number): Point => {
    const { rect, scale } = stageOf(el);
    return { x: (clientX - rect.left) / scale, y: (clientY - rect.top) / scale };
  };

  // A gesture ends on window, not on the dragged element: a touchpad can release outside the
  // element or the window, lose capture, or send no pointerup at all (button already up).
  const begin = useCallback((id: InstanceId, size: number, el: HTMLElement, pointerId: number, startX: number, startY: number) => {
    stop.current?.();
    dragging.current = false;
    suppressClick.current = false;
    const shake = new ShakeDetector();
    let shaking = false;

    const finish = (clientX: number, clientY: number, drop: boolean) => {
      const was = dragging.current;
      end();
      if (!drop || !was) return;
      // A drag is not a tap: swallow the click that follows the pointerup.
      suppressClick.current = true;
      const target = document.elementsFromPoint(clientX, clientY)
        .map((x) => x.closest<HTMLElement>('[data-drop]'))
        .find((x): x is HTMLElement => x !== null);
      const to = target?.dataset.drop as PlaceTo | undefined;
      if (target && to) onDropRef.current({ id, to, local: localPoint(target, clientX, clientY) });
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (e.buttons === 0 && e.pointerType === 'mouse') {
        finish(e.clientX, e.clientY, true);   // the release was missed
        return;
      }
      if (!dragging.current && Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_THRESHOLD_PX) return;
      dragging.current = true;
      const at = toStage(el, e.clientX, e.clientY);
      if (onShakeRef.current && shake.feed(at.x, e.timeStamp)) {
        shaking = true;
        onShakeRef.current(id);
      }
      setDrag({ id, size, at, shaking });
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerId === pointerId) finish(e.clientX, e.clientY, true);
    };
    const onCancel = (e: PointerEvent) => {
      if (e.pointerId === pointerId) finish(e.clientX, e.clientY, false);
    };
    const onBlur = () => finish(0, 0, false);
    function end() {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onBlur);
      stop.current = null;
      dragging.current = false;
      setDrag(null);
    }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onBlur);
    stop.current = end;
  }, []);

  useEffect(() => () => stop.current?.(), []);
  useEffect(() => {
    if (!enabled) stop.current?.();
  }, [enabled]);

  const bind = useCallback((id: InstanceId, size: number) => ({
    onPointerDown(e: ReactPointerEvent<HTMLElement>) {
      if (!enabled || e.button !== 0) return;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // capture is a convenience; window listeners carry the gesture
      }
      begin(id, size, e.currentTarget, e.pointerId, e.clientX, e.clientY);
    },
    /** The browser's own drag-and-drop would cancel the pointer stream mid-gesture. */
    onDragStart(e: ReactDragEvent<HTMLElement>) {
      e.preventDefault();
    },
  }), [enabled, begin]);

  /** Call from onClick: true when the click is the tail of a drag and must be ignored. */
  const consumeDragClick = useCallback(() => {
    const was = suppressClick.current;
    suppressClick.current = false;
    return was;
  }, []);

  return { drag, bind, consumeDragClick };
}
