import type { MidiManager } from './midi';
import { Fader } from './fader';
import { PARAMS, PARAM_BY_KEY, paramMessage } from './alphajuno';
import type { ParamDef, SynthState } from './alphajuno';

// Throttled sender. Parameter changes are coalesced per key (only the latest
// value matters) and drained a few messages per tick, so dragging faders can
// never flood a 31.25 kbaud DIN link and push the sequencer's notes late.
// A 10-byte SysEx takes ~3.2 ms on DIN: 3 per 25 ms tick ≈ 40 % of the bus.
// These are live control messages sent immediately — they never go through
// (or wait on) the lookahead scheduler.
const TICK_MS = 25;
const MSGS_PER_TICK = 3;

class ParamSender {
  private pending = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  onError: (err: unknown) => void = () => {};

  constructor(private getTarget: () => { out: MIDIOutput | null; channel: number }) {}

  enqueue(key: string, value: number): void {
    // Re-insert so a key keeps its latest value but moves to the back.
    this.pending.delete(key);
    this.pending.set(key, value);
    if (this.timer === null) this.flush();
  }

  private flush(): void {
    this.timer = null;
    const { out, channel } = this.getTarget();
    if (!out) { this.pending.clear(); return; }

    let sent = 0;
    for (const [key, value] of this.pending) {
      if (sent >= MSGS_PER_TICK) break;
      this.pending.delete(key);
      const def = PARAM_BY_KEY.get(key);
      if (!def) continue;
      try {
        out.send(paramMessage(def, value, channel));
      } catch (err) {
        this.onError(err);   // e.g. SysEx not permitted
      }
      sent++;
    }
    // After sending, hold the pacing window open even if the queue is empty, so
    // the next change also waits a full tick.
    if (sent > 0 || this.pending.size > 0) this.timer = setTimeout(() => this.flush(), TICK_MS);
  }
}

export class SynthPanel {
  readonly el: HTMLElement;
  private state: SynthState;
  private midi: MidiManager;
  private onChange: () => void;
  private output: MIDIOutput | null = null;

  private portSelect!: HTMLSelectElement;
  private chanSelect!: HTMLSelectElement;
  private warnEl!: HTMLElement;
  private stripFaders!: HTMLElement;
  private drawerBody!: HTMLElement;
  private toggleBtn!: HTMLButtonElement;

  // Every on-screen fader per param key (strip + programmer), kept in sync.
  private faders = new Map<string, Fader[]>();
  private pinButtons = new Map<string, HTMLButtonElement>();
  private sender: ParamSender;

  constructor(state: SynthState, midi: MidiManager, onChange: () => void) {
    this.state = state;
    this.midi = midi;
    this.onChange = onChange;
    this.sender = new ParamSender(() => ({ out: this.output, channel: this.state.channel }));
    this.sender.onError = () => this.showWarning('SysEx blocked — allow SysEx for this page');
    this.el = this.build();
    this.rebuild();
    this.populatePorts();
  }

  getState(): SynthState { return this.state; }

  // Replace the whole state (restore / import) and redraw.
  setState(state: SynthState): void {
    this.state = state;
    this.chanSelect.value = String(state.channel);
    this.rebuild();
    this.populatePorts();
  }

  populatePorts(): void {
    const outputs = this.midi.getOutputs();
    this.portSelect.innerHTML = '<option value="">— no output —</option>';
    for (const o of outputs) {
      const opt = document.createElement('option');
      opt.value = o.id;
      opt.textContent = o.name ?? o.id;
      this.portSelect.appendChild(opt);
    }
    const match = this.state.portName
      ? outputs.find(o => o.name === this.state.portName)
      : undefined;
    this.portSelect.value = match ? match.id : '';
    this.output = match ?? null;
    if (!this.midi.sysexEnabled && this.midi.isReady()) {
      this.showWarning('SysEx not permitted — only MOD/PORTA/VOLUME work');
    }
  }

  // ── Build ────────────────────────────────────────────────────────────────

  private build(): HTMLElement {
    const dock = document.createElement('div');
    dock.className = 'synth-dock';

    // Full programmer (unfolds upwards over the sequencer)
    const drawer = document.createElement('div');
    drawer.className = 'synth-drawer';
    const head = document.createElement('div');
    head.className = 'pg-head';
    head.innerHTML = `<span class="pg-title">ALPHA JUNO PROGRAMMER</span>
      <span class="pg-hint">◆ = show on performance strip · double-tap = default · Shift = fine</span>`;
    const sendAll = this.button('SEND ALL', 'pg-btn', () => this.sendAll());
    sendAll.title = 'Send every parameter to the synth (it cannot report its current patch)';
    const init = this.button('INIT', 'pg-btn', () => {
      for (const p of PARAMS) this.setParam(p, p.def);
      this.sendAll();
    });
    head.append(sendAll, init);
    this.drawerBody = document.createElement('div');
    this.drawerBody.className = 'pg-body';
    drawer.append(head, this.drawerBody);

    // Performance strip (always visible)
    const strip = document.createElement('div');
    strip.className = 'synth-strip';

    const conf = document.createElement('div');
    conf.className = 'strip-conf';
    const name = document.createElement('div');
    name.className = 'strip-name';
    name.textContent = 'ALPHA JUNO';

    this.portSelect = document.createElement('select');
    this.portSelect.addEventListener('change', () => {
      const id = this.portSelect.value;
      this.output = id ? (this.midi.getOutputs().find(o => o.id === id) ?? null) : null;
      this.state.portName = this.output?.name ?? null;
      this.onChange();
    });

    this.chanSelect = document.createElement('select');
    for (let c = 1; c <= 16; c++) {
      const opt = document.createElement('option');
      opt.value = String(c);
      opt.textContent = `CH ${c}`;
      this.chanSelect.appendChild(opt);
    }
    this.chanSelect.value = String(this.state.channel);
    this.chanSelect.addEventListener('change', () => {
      this.state.channel = parseInt(this.chanSelect.value, 10);
      this.onChange();
    });

    this.warnEl = document.createElement('div');
    this.warnEl.className = 'strip-warn';

    conf.append(name, this.portSelect, this.chanSelect, this.warnEl);

    this.stripFaders = document.createElement('div');
    this.stripFaders.className = 'strip-faders';

    this.toggleBtn = this.button('', 'strip-toggle', () => this.setOpen(!this.state.open));

    strip.append(conf, this.stripFaders, this.toggleBtn);
    dock.append(drawer, strip);
    return dock;
  }

  private rebuild(): void {
    this.faders.clear();
    this.pinButtons.clear();
    this.buildProgrammer();
    this.buildStrip();
    this.setOpen(this.state.open, false);
  }

  private buildProgrammer(): void {
    this.drawerBody.innerHTML = '';
    let section: HTMLElement | null = null;
    let cols: HTMLElement | null = null;
    let current = '';
    for (const p of PARAMS) {
      if (p.section !== current) {
        current = p.section;
        section = document.createElement('div');
        section.className = 'pg-section';
        const title = document.createElement('div');
        title.className = 'pg-section-title';
        title.textContent = p.section;
        cols = document.createElement('div');
        cols.className = 'pg-cols';
        section.append(title, cols);
        this.drawerBody.appendChild(section);
      }
      const col = document.createElement('div');
      col.className = 'pg-col';
      col.appendChild(this.makeFader(p, 120));

      const pin = this.button('◆', 'pg-pin', () => this.togglePin(p.key));
      pin.title = 'Show on the performance strip';
      this.pinButtons.set(p.key, pin);
      col.appendChild(pin);
      cols!.appendChild(col);
    }
    this.refreshPins();
  }

  private buildStrip(): void {
    // Drop old strip faders from the registry before rebuilding.
    for (const [key, list] of this.faders) {
      this.faders.set(key, list.filter(f => !this.stripFaders.contains(f.el)));
    }
    this.stripFaders.innerHTML = '';
    // Pinned faders are shown in programmer order, framed per section exactly
    // like the programmer (so a pinned VCF CUTOFF sits under a VCF band).
    let cols: HTMLElement | null = null;
    let current = '';
    for (const p of PARAMS) {
      if (!this.state.pinned.includes(p.key)) continue;
      if (p.section !== current) {
        current = p.section;
        const section = document.createElement('div');
        section.className = 'pg-section strip-section';
        const title = document.createElement('div');
        title.className = 'pg-section-title';
        title.textContent = p.section;
        cols = document.createElement('div');
        cols.className = 'pg-cols';
        section.append(title, cols);
        this.stripFaders.appendChild(section);
      }
      // Same column as in the programmer (fader height + ◆), so the strip is
      // exactly one programmer row tall. Here ◆ is always lit and unpins.
      const col = document.createElement('div');
      col.className = 'pg-col';
      col.appendChild(this.makeFader(p, 120));
      const unpin = this.button('◆', 'pg-pin active', () => this.togglePin(p.key));
      unpin.title = 'Remove from the performance strip';
      col.appendChild(unpin);
      cols!.appendChild(col);
    }
    if (this.state.pinned.length === 0) {
      this.stripFaders.innerHTML = '<span class="strip-empty">Open the programmer and tap ◆ to pin controls here</span>';
    }
  }

  private makeFader(p: ParamDef, slotHeight: number): HTMLElement {
    const f = new Fader({
      max: p.max,
      value: this.state.values[p.key] ?? p.def,
      default: p.def,
      slotHeight,
      label: p.label,
      format: p.format,
      onChange: v => this.setParam(p, v, f),
    });
    const list = this.faders.get(p.key) ?? [];
    list.push(f);
    this.faders.set(p.key, list);
    return f.el;
  }

  // ── Actions ──────────────────────────────────────────────────────────────

  private setParam(p: ParamDef, v: number, source?: Fader): void {
    this.state.values[p.key] = v;
    for (const f of this.faders.get(p.key) ?? []) if (f !== source) f.setValue(v);
    this.sender.enqueue(p.key, v);
    this.onChange();
  }

  private sendAll(): void {
    for (const p of PARAMS) this.sender.enqueue(p.key, this.state.values[p.key] ?? p.def);
  }

  private togglePin(key: string): void {
    const i = this.state.pinned.indexOf(key);
    if (i >= 0) this.state.pinned.splice(i, 1);
    else this.state.pinned.push(key);
    this.refreshPins();
    this.buildStrip();
    this.onChange();
  }

  private refreshPins(): void {
    for (const [key, btn] of this.pinButtons) {
      btn.classList.toggle('active', this.state.pinned.includes(key));
    }
  }

  private setOpen(open: boolean, save = true): void {
    this.state.open = open;
    this.el.classList.toggle('open', open);
    this.toggleBtn.textContent = open ? 'PROGRAMMER ▼' : 'PROGRAMMER ▲';
    if (save) this.onChange();
  }

  private showWarning(text: string): void {
    this.warnEl.textContent = text;
  }

  private button(text: string, cls: string, fn: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.className = cls;
    b.textContent = text;
    b.style.touchAction = 'none';
    b.addEventListener('pointerdown', e => { e.preventDefault(); fn(); });
    return b;
  }
}
