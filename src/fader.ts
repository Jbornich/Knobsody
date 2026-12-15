// Vertical fader styled after hardware programmer sliders (slot + flat cap with
// a centre line). Relative drag: touching the cap or slot never makes the value
// jump — it only moves by the drag distance, which is what you want live.
// Pointer Events + setPointerCapture, tracked per pointerId so several faders
// can be moved at once (multi-touch). Shift = fine mode. Double-tap = default.

export interface FaderConfig {
  max: number;               // range 0..max (integers)
  value: number;
  default: number;
  slotHeight: number;        // px length of the travel
  label: string;
  format?: (v: number) => string;
  onChange: (v: number) => void;
}

const CAP_H = 18;

export class Fader {
  readonly el: HTMLElement;
  private value: number;
  private readonly cfg: FaderConfig;
  private cap: HTMLElement;
  private readout: HTMLElement;
  private ptrs = new Map<number, { startY: number; startValue: number; fine: boolean }>();
  private lastTapMs = 0;

  constructor(cfg: FaderConfig) {
    this.cfg = cfg;
    this.value = this.clamp(cfg.value);

    this.el = document.createElement('div');
    this.el.className = 'fader';

    this.readout = document.createElement('div');
    this.readout.className = 'fader-value';

    const slot = document.createElement('div');
    slot.className = 'fader-slot';
    slot.style.height = `${cfg.slotHeight + CAP_H}px`;
    slot.style.touchAction = 'none';

    // Detent ticks for stepped (switch-like) parameters.
    if (cfg.max <= 12) {
      for (let i = 0; i <= cfg.max; i++) {
        const tick = document.createElement('div');
        tick.className = 'fader-tick';
        tick.style.bottom = `${CAP_H / 2 + (i / cfg.max) * cfg.slotHeight}px`;
        slot.appendChild(tick);
      }
    }

    const groove = document.createElement('div');
    groove.className = 'fader-groove';
    slot.appendChild(groove);

    this.cap = document.createElement('div');
    this.cap.className = 'fader-cap';
    this.cap.style.height = `${CAP_H}px`;
    slot.appendChild(this.cap);

    const label = document.createElement('div');
    label.className = 'fader-label';
    label.textContent = cfg.label;

    this.el.append(this.readout, slot, label);
    this.render();
    this.attach(slot);
  }

  getValue(): number { return this.value; }

  // Programmatic update (e.g. mirrored from another fader for the same param).
  setValue(v: number, emit = false): void {
    const nv = this.clamp(v);
    if (nv === this.value) return;
    this.value = nv;
    this.render();
    if (emit) this.cfg.onChange(nv);
  }

  private clamp(v: number): number {
    return Math.max(0, Math.min(this.cfg.max, Math.round(v)));
  }

  private render(): void {
    const t = this.cfg.max > 0 ? this.value / this.cfg.max : 0;
    this.cap.style.bottom = `${t * this.cfg.slotHeight}px`;
    this.readout.textContent = this.cfg.format ? this.cfg.format(this.value) : String(this.value);
  }

  private attach(slot: HTMLElement): void {
    // Full travel = slot height, but stepped faders get at least 24 px/step so
    // they are easy to land on with a finger.
    const pxPerUnit = Math.max(this.cfg.slotHeight / this.cfg.max, this.cfg.max <= 12 ? 24 : 0);

    slot.addEventListener('pointerdown', (e: PointerEvent) => {
      e.preventDefault();
      const now = performance.now();
      if (now - this.lastTapMs < 300) {
        this.lastTapMs = 0;
        this.setValue(this.cfg.default, true);
        return;
      }
      this.lastTapMs = now;
      slot.setPointerCapture(e.pointerId);
      this.ptrs.set(e.pointerId, { startY: e.clientY, startValue: this.value, fine: e.shiftKey });
      this.el.classList.add('active');
    });

    slot.addEventListener('pointermove', (e: PointerEvent) => {
      const p = this.ptrs.get(e.pointerId);
      if (!p) return;
      const scale = e.shiftKey || p.fine ? 4 : 1;
      const delta = (p.startY - e.clientY) / (pxPerUnit * scale);
      this.setValue(p.startValue + delta, true);
    });

    const end = (e: PointerEvent) => {
      this.ptrs.delete(e.pointerId);
      if (this.ptrs.size === 0) this.el.classList.remove('active');
    };
    slot.addEventListener('pointerup', end);
    slot.addEventListener('pointercancel', end);
  }
}
