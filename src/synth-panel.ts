import type { MidiManager } from './midi';
import { Fader } from './fader';
import {
  PARAMS, PARAM_BY_KEY, SECTIONS, paramMessage, initValues,
  programNumber, programFromNumber, parseToneSysex,
  randomTone, varyTone, morphTone,
} from './alphajuno';
import type { ParamDef, Patch, SynthState, ToneGroup } from './alphajuno';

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

  // Drop queued parameter changes (e.g. before a program change, whose new
  // tone must not be overwritten by stale values from the old one).
  clear(): void { this.pending.clear(); }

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

const GROUP_LABEL: Record<ToneGroup, string> = { T: 'PRESET', M: 'MEMORY' };

export class SynthPanel {
  readonly el: HTMLElement;
  private state: SynthState;
  private midi: MidiManager;
  private onChange: () => void;
  private output: MIDIOutput | null = null;
  private input: MIDIInput | null = null;

  private portSelect!: HTMLSelectElement;
  private inSelect!: HTMLSelectElement;
  private chanSelect!: HTMLSelectElement;
  private warnEl!: HTMLElement;
  private stripFaders!: HTMLElement;
  private drawerTop!: HTMLElement;
  private drawerBody!: HTMLElement;
  private toggleBtn!: HTMLButtonElement;

  // Display + program selector
  private lcdMain!: HTMLElement;
  private lcdStatus!: HTMLElement;
  private groupBtns = new Map<ToneGroup, HTMLButtonElement>();
  private bankBtns: HTMLButtonElement[] = [];
  private numberBtns: HTMLButtonElement[] = [];
  private programKnown = true;   // false right after a PC we have no data for

  // Library + randomizer
  private nameInput!: HTMLInputElement;
  private libList!: HTMLElement;
  private selectedPatch = -1;
  private lockBtns = new Map<string, HTMLButtonElement>();

  // Morph
  private morphFader: Fader | null = null;
  private morphInfo: { a: HTMLButtonElement; b: HTMLButtonElement } | null = null;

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
    this.selectedPatch = -1;
    this.rebuild();
    this.populatePorts();
  }

  populatePorts(): void {
    const outputs = this.midi.getOutputs();
    this.portSelect.innerHTML = '<option value="">— no output —</option>';
    for (const o of outputs) {
      const opt = document.createElement('option');
      opt.value = o.id;
      opt.textContent = `OUT: ${o.name ?? o.id}`;
      this.portSelect.appendChild(opt);
    }
    const match = this.state.portName
      ? outputs.find(o => o.name === this.state.portName)
      : undefined;
    this.portSelect.value = match ? match.id : '';
    this.output = match ?? null;

    const inputs = this.midi.getInputs();
    this.inSelect.innerHTML = '<option value="">— no input (no sync) —</option>';
    for (const i of inputs) {
      const opt = document.createElement('option');
      opt.value = i.id;
      opt.textContent = `IN: ${i.name ?? i.id}`;
      this.inSelect.appendChild(opt);
    }
    const inMatch = this.state.inPortName
      ? inputs.find(i => i.name === this.state.inPortName)
      : undefined;
    this.inSelect.value = inMatch ? inMatch.id : '';
    this.bindInput(inMatch ?? null);

    if (!this.midi.sysexEnabled && this.midi.isReady()) {
      this.showWarning('SysEx not permitted — only program change and MOD/PORTA/VOLUME work');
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
    sendAll.title = 'Send every parameter to the synth';
    const init = this.button('INIT', 'pg-btn', () => {
      this.applyValues(initValues(), { send: true, edited: false, name: 'INIT' });
    });
    head.append(sendAll, init);
    this.drawerTop = document.createElement('div');
    this.drawerTop.className = 'pg-body pg-top';
    this.drawerBody = document.createElement('div');
    this.drawerBody.className = 'pg-body';
    drawer.append(head, this.drawerTop, this.drawerBody);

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

    this.inSelect = document.createElement('select');
    this.inSelect.title = 'MIDI IN from the synth: selecting a tone on the synth updates the faders';
    this.inSelect.addEventListener('change', () => {
      const id = this.inSelect.value;
      const inp = id ? (this.midi.getInputs().find(i => i.id === id) ?? null) : null;
      this.state.inPortName = inp?.name ?? null;
      this.bindInput(inp);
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

    conf.append(name, this.portSelect, this.inSelect, this.chanSelect, this.warnEl);

    this.stripFaders = document.createElement('div');
    this.stripFaders.className = 'strip-faders';

    this.toggleBtn = this.button('', 'strip-toggle', () => this.setOpen(!this.state.open));
    const hideBtn = this.button('HIDE ▼', 'strip-toggle strip-hide', () => this.setHidden(true));
    hideBtn.title = 'Fold the programmer away to give the sequencer all the room';
    const side = document.createElement('div');
    side.className = 'strip-side';
    side.append(this.toggleBtn, hideBtn);

    strip.append(conf, this.stripFaders, side);

    // Folded-away state: only a small floating tab remains. It is absolutely
    // positioned, so the dock takes no layout height at all.
    const tab = this.button('SYNTH ▲', 'synth-tab', () => this.setHidden(false));
    tab.title = 'Show the synth programmer';

    dock.append(drawer, strip, tab);
    return dock;
  }

  private rebuild(): void {
    this.faders.clear();
    this.pinButtons.clear();
    this.buildTop();
    this.buildProgrammer();
    this.buildStrip();
    this.setOpen(this.state.open, false);
  }

  // A framed section with a dark title band (shared by every panel area).
  private section(title: string, extraClass = ''): { section: HTMLElement; body: HTMLElement } {
    const section = document.createElement('div');
    section.className = `pg-section ${extraClass}`.trim();
    const band = document.createElement('div');
    band.className = 'pg-section-title';
    band.textContent = title;
    const body = document.createElement('div');
    body.className = 'pg-cols';
    section.append(band, body);
    return { section, body };
  }

  private row(...children: HTMLElement[]): HTMLElement {
    const r = document.createElement('div');
    r.className = 'pg-row';
    r.append(...children);
    return r;
  }

  private tag(text: string): HTMLElement {
    const t = document.createElement('span');
    t.className = 'pg-tag';
    t.textContent = text;
    return t;
  }

  // PROGRAM · LIBRARY · RANDOM
  private buildTop(): void {
    this.drawerTop.innerHTML = '';

    // PROGRAM: display + tone selector, laid out like the synth's own
    // group / BANK / NUMBER buttons. A NUMBER press sends the Program Change.
    const prog = this.section('PROGRAM', 'pg-stack');
    const lcd = document.createElement('div');
    lcd.className = 'pg-lcd';
    this.lcdMain = document.createElement('div');
    this.lcdMain.className = 'pg-lcd-main';
    this.lcdStatus = document.createElement('div');
    this.lcdStatus.className = 'pg-lcd-status';
    lcd.append(this.lcdMain, this.lcdStatus);

    this.groupBtns.clear();
    const groupRow = this.row();
    for (const g of ['T', 'M'] as ToneGroup[]) {
      const b = this.button(GROUP_LABEL[g], 'pg-btn pg-group', () => {
        this.state.group = g;
        this.refreshProgram();
        this.onChange();
      });
      this.groupBtns.set(g, b);
      groupRow.appendChild(b);
    }

    const bankRow = this.row(this.tag('BANK'));
    const numRow = this.row(this.tag('NUMBER'));
    this.bankBtns = [];
    this.numberBtns = [];
    for (let i = 1; i <= 8; i++) {
      const b = this.button(String(i), 'pg-key', () => {
        this.state.bank = i;
        this.refreshProgram();
        this.onChange();
      });
      this.bankBtns.push(b);
      bankRow.appendChild(b);
      const n = this.button(String(i), 'pg-key', () => this.selectProgram(i));
      this.numberBtns.push(n);
      numRow.appendChild(n);
    }
    prog.body.append(lcd, groupRow, bankRow, numRow);

    // LIBRARY: Knobsody's own patches (they travel with the setup JSON).
    const lib = this.section('LIBRARY', 'pg-stack pg-lib');
    this.nameInput = document.createElement('input');
    this.nameInput.type = 'text';
    this.nameInput.className = 'pg-name-input';
    this.nameInput.maxLength = 24;
    this.nameInput.placeholder = 'patch name';
    const save = this.button('SAVE', 'pg-btn', () => this.savePatch());
    const del = this.button('DELETE', 'pg-btn', () => this.deletePatch());
    const setA = this.button('SET A', 'pg-btn', () => this.setMorphSlot('A'));
    const setB = this.button('SET B', 'pg-btn', () => this.setMorphSlot('B'));
    setA.title = 'Store the current sound as morph source A';
    setB.title = 'Store the current sound as morph target B';
    this.libList = document.createElement('div');
    this.libList.className = 'pg-lib-list';
    lib.body.append(this.row(this.nameInput, save, del), this.row(setA, setB), this.libList);

    // RANDOM: new tone / nudge the current one; locked sections stay put.
    const rand = this.section('RANDOM', 'pg-stack');
    const random = this.button('RANDOM', 'pg-btn', () => {
      this.applyValues(randomTone(this.state.values, this.state.locks),
        { send: true, edited: true, name: 'RANDOM' });
    });
    const vary = this.button('VARY', 'pg-btn', () => {
      this.applyValues(varyTone(this.state.values, this.state.locks), { send: true, edited: true });
    });
    random.title = 'A new random tone (locked sections are kept)';
    vary.title = 'Nudge the current tone a little';
    const lockRow = this.row();
    lockRow.classList.add('pg-wrap');
    this.lockBtns.clear();
    for (const s of SECTIONS) {
      const b = this.button(s, 'pg-lock', () => {
        const i = this.state.locks.indexOf(s);
        if (i >= 0) this.state.locks.splice(i, 1); else this.state.locks.push(s);
        this.refreshLocks();
        this.onChange();
      });
      this.lockBtns.set(s, b);
      lockRow.appendChild(b);
    }
    rand.body.append(this.row(random, vary), this.tag('LOCK (keep as is)'), lockRow);

    this.drawerTop.append(prog.section, lib.section, rand.section);
    this.refreshProgram();
    this.refreshLibrary();
    this.refreshLocks();
  }

  private buildProgrammer(): void {
    this.drawerBody.innerHTML = '';
    let cols: HTMLElement | null = null;
    let current = '';
    for (const p of PARAMS) {
      if (p.section !== current) {
        current = p.section;
        const s = this.section(p.section);
        cols = s.body;
        this.drawerBody.appendChild(s.section);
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
    this.stripFaders.appendChild(this.buildMorph());

    // Pinned faders are shown in programmer order, framed per section exactly
    // like the programmer (so a pinned VCF CUTOFF sits under a VCF band).
    let cols: HTMLElement | null = null;
    let current = '';
    for (const p of PARAMS) {
      if (!this.state.pinned.includes(p.key)) continue;
      if (p.section !== current) {
        current = p.section;
        const s = this.section(p.section, 'strip-section');
        cols = s.body;
        this.stripFaders.appendChild(s.section);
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
      const hint = document.createElement('span');
      hint.className = 'strip-empty';
      hint.textContent = 'Open the programmer and tap ◆ to pin controls here';
      this.stripFaders.appendChild(hint);
    }
  }

  // MORPH: one fader glides every tone parameter from patch A to patch B.
  private buildMorph(): HTMLElement {
    const s = this.section('MORPH', 'strip-section');
    const col = document.createElement('div');
    col.className = 'pg-col';
    this.morphFader = new Fader({
      max: 127,
      value: this.state.morph,
      default: 0,
      slotHeight: 120,
      label: 'A ⇄ B',
      format: v => (v === 0 ? 'A' : v === 127 ? 'B' : `${Math.round(v / 1.27)}%`),
      onChange: v => this.setMorph(v),
    });
    col.appendChild(this.morphFader.el);
    const spacer = document.createElement('div');
    spacer.className = 'pg-pin-spacer';
    col.appendChild(spacer);

    // A / B jump buttons show what is loaded in each slot.
    const ends = document.createElement('div');
    ends.className = 'morph-ends';
    const b = this.button('', 'morph-end', () => this.jumpMorph(127));
    const a = this.button('', 'morph-end', () => this.jumpMorph(0));
    ends.append(b, a);
    this.morphInfo = { a, b };
    s.body.append(col, ends);
    this.refreshMorph();
    return s.section;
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

  // ── Parameter state ──────────────────────────────────────────────────────

  // A fader moved by the user.
  private setParam(p: ParamDef, v: number, source?: Fader): void {
    this.state.values[p.key] = v;
    for (const f of this.faders.get(p.key) ?? []) if (f !== source) f.setValue(v);
    this.sender.enqueue(p.key, v);
    if (p.kind === 'sysex') this.state.edited = true;
    this.refreshDisplay();
    this.onChange();
  }

  // Apply a set of values (patch recall, random, morph, incoming sync). Only
  // values that actually change are sent, so a morph sweep sends little.
  private applyValues(
    values: Record<string, number>,
    opts: { send: boolean; edited: boolean; name?: string },
  ): void {
    for (const p of PARAMS) {
      const v = values[p.key];
      if (v === undefined || v === this.state.values[p.key]) continue;
      this.state.values[p.key] = v;
      for (const f of this.faders.get(p.key) ?? []) f.setValue(v);
      if (opts.send) this.sender.enqueue(p.key, v);
    }
    this.state.edited = opts.edited;
    if (opts.name !== undefined) this.state.toneName = opts.name;
    this.refreshDisplay();
    this.onChange();
  }

  private sendAll(): void {
    for (const p of PARAMS) this.sender.enqueue(p.key, this.state.values[p.key] ?? p.def);
    this.setStatus('Sent all parameters');
  }

  // ── Program change ───────────────────────────────────────────────────────

  private selectProgram(number: number): void {
    this.state.number = number;
    const pc = programNumber(this.state.group, this.state.bank, number);
    const ch = (this.state.channel - 1) & 0x0f;
    this.sender.clear();
    if (this.output) {
      try { this.output.send([0xc0 | ch, pc]); } catch { /* port gone */ }
    }
    // The synth does not answer a Program Change with its tone data, so the
    // faders no longer describe the sound until it is synced or re-sent.
    this.programKnown = false;
    this.state.toneName = '';
    this.state.edited = false;
    this.refreshProgram();
    this.setStatus(this.input
      ? `PC ${pc} sent — press the tone on the synth to sync faders`
      : `PC ${pc} sent — faders not synced (no MIDI IN)`);
    this.onChange();
  }

  private refreshProgram(): void {
    for (const [g, b] of this.groupBtns) b.classList.toggle('active', g === this.state.group);
    this.bankBtns.forEach((b, i) => b.classList.toggle('active', i + 1 === this.state.bank));
    this.numberBtns.forEach((b, i) => b.classList.toggle('active', i + 1 === this.state.number));
    this.refreshDisplay();
  }

  private refreshDisplay(): void {
    if (!this.lcdMain) return;
    const loc = `${this.state.group}-${this.state.bank}${this.state.number}`;
    const name = this.state.toneName || (this.programKnown ? '' : '?');
    this.lcdMain.textContent = `${loc}${this.state.edited ? '*' : ' '} ${name}`;
  }

  private setStatus(text: string): void {
    if (this.lcdStatus) this.lcdStatus.textContent = text;
  }

  // ── MIDI IN sync ─────────────────────────────────────────────────────────

  private bindInput(inp: MIDIInput | null): void {
    if (this.input === inp) return;
    if (this.input) this.input.onmidimessage = null;
    this.input = inp;
    if (inp) inp.onmidimessage = e => { if (e.data) this.handleIncoming(e.data); };
  }

  // Tone data from the synth updates the faders WITHOUT sending anything back
  // (no echo loops, no wasted bandwidth).
  private handleIncoming(d: Uint8Array): void {
    const ch = this.state.channel;
    if ((d[0] & 0xf0) === 0xc0 && (d[0] & 0x0f) === ch - 1 && d.length >= 2) {
      const p = programFromNumber(d[1]);
      this.state.group = p.group;
      this.state.bank = p.bank;
      this.state.number = p.number;
      this.refreshProgram();
      this.onChange();
      return;
    }
    if (d[0] !== 0xf0) return;
    const msg = parseToneSysex(d);
    if (!msg || msg.channel !== ch) return;
    if (msg.type === 'apr') {
      this.programKnown = true;
      this.applyValues(msg.values, { send: false, edited: false, name: msg.name || 'FROM SYNTH' });
      this.setStatus('Synced from synth');
    } else {
      const p = PARAM_BY_KEY.get(msg.key)!;
      this.state.values[p.key] = msg.value;
      for (const f of this.faders.get(p.key) ?? []) f.setValue(msg.value);
      this.state.edited = true;
      this.refreshDisplay();
      this.onChange();
    }
  }

  // ── Library ──────────────────────────────────────────────────────────────

  private savePatch(): void {
    const name = (this.nameInput.value.trim() || this.state.toneName || 'PATCH').slice(0, 24);
    const patch: Patch = { name, values: { ...this.state.values } };
    // Saving under an existing name overwrites it.
    const i = this.state.patches.findIndex(p => p.name === name);
    if (i >= 0) this.state.patches[i] = patch; else this.state.patches.push(patch);
    this.selectedPatch = i >= 0 ? i : this.state.patches.length - 1;
    this.state.toneName = name;
    this.state.edited = false;
    this.nameInput.value = '';
    this.refreshLibrary();
    this.refreshDisplay();
    this.setStatus(`Saved "${name}"`);
    this.onChange();
  }

  private deletePatch(): void {
    if (this.selectedPatch < 0 || this.selectedPatch >= this.state.patches.length) {
      this.setStatus('Tap a patch first, then DELETE');
      return;
    }
    const [gone] = this.state.patches.splice(this.selectedPatch, 1);
    this.selectedPatch = -1;
    this.refreshLibrary();
    this.setStatus(`Deleted "${gone.name}"`);
    this.onChange();
  }

  private loadPatch(i: number): void {
    const patch = this.state.patches[i];
    if (!patch) return;
    this.selectedPatch = i;
    this.programKnown = true;
    this.applyValues(patch.values, { send: true, edited: false, name: patch.name });
    this.refreshLibrary();
    this.setStatus(`Loaded "${patch.name}"`);
  }

  private refreshLibrary(): void {
    this.libList.innerHTML = '';
    if (this.state.patches.length === 0) {
      this.libList.innerHTML = '<span class="pg-empty">No patches yet — tweak a sound and press SAVE</span>';
      return;
    }
    this.state.patches.forEach((p, i) => {
      const chip = this.button(p.name, 'pg-chip', () => this.loadPatch(i));
      chip.classList.toggle('active', i === this.selectedPatch);
      this.libList.appendChild(chip);
    });
  }

  // ── Randomize locks ──────────────────────────────────────────────────────

  private refreshLocks(): void {
    for (const [s, b] of this.lockBtns) b.classList.toggle('active', this.state.locks.includes(s));
  }

  // ── Morph ────────────────────────────────────────────────────────────────

  private setMorphSlot(slot: 'A' | 'B'): void {
    const patch: Patch = { name: this.state.toneName || slot, values: { ...this.state.values } };
    if (slot === 'A') this.state.morphA = patch; else this.state.morphB = patch;
    // The current sound sits exactly at that end of the morph.
    this.state.morph = slot === 'A' ? 0 : 127;
    this.morphFader?.setValue(this.state.morph);
    this.refreshMorph();
    this.setStatus(`Morph ${slot} = "${patch.name}"`);
    this.onChange();
  }

  private setMorph(v: number): void {
    this.state.morph = v;
    const { morphA: a, morphB: b } = this.state;
    if (!a || !b) {
      this.setStatus('Set morph A and B in the LIBRARY first');
      this.onChange();
      return;
    }
    const name = v === 0 ? a.name : v === 127 ? b.name : `${a.name} ⇄ ${b.name}`;
    this.applyValues(morphTone(a, b, v / 127), { send: true, edited: v !== 0 && v !== 127, name });
  }

  private jumpMorph(v: number): void {
    this.morphFader?.setValue(v);
    this.setMorph(v);
  }

  private refreshMorph(): void {
    if (!this.morphInfo) return;
    const { morphA: a, morphB: b } = this.state;
    this.morphInfo.a.textContent = `A  ${a ? a.name : '—'}`;
    this.morphInfo.b.textContent = `B  ${b ? b.name : '—'}`;
    this.morphFader?.el.classList.toggle('disabled', !a || !b);
  }

  // ── Pins / open / misc ───────────────────────────────────────────────────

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
    this.el.classList.toggle('folded', this.state.hidden);
    if (save) this.onChange();
  }

  private setHidden(hidden: boolean): void {
    this.state.hidden = hidden;
    if (hidden) this.state.open = false;   // reopening shows the strip first
    this.setOpen(this.state.open);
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
