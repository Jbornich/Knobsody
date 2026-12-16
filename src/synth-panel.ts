import type { MidiManager } from './midi';
import { Fader } from './fader';
import { PROFILES, profileOf } from './synths';
import {
  sk, slotOf, initValues, sectionsOf, newInstance, randomTone, varyTone, morphTone, pmin,
} from './synths/common';
import type {
  ParamDef, Patch, RackState, SynthInstance, SynthProfile, Incoming, VoiceCtx,
} from './synths/types';

// ── Throttled sender ──────────────────────────────────────────────────────
// Parameter changes are coalesced per storage key (only the latest value
// matters) and drained within a byte budget per tick, so faders can never
// flood a 31.25 kbaud DIN link and push the sequencer's notes late.
// ~32 bytes per 25 ms ≈ 40 % of a DIN link. These live control messages are
// sent immediately — they never go through (or wait on) the lookahead
// scheduler.
const TICK_MS = 25;
const BYTES_PER_TICK = 32;
// A tone from the synth is learned for a location only if it arrives this
// close to the synth's Program Change (in either order).
const LEARN_WINDOW_MS = 1000;

class ParamSender {
  private pending = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  onError: (err: unknown) => void = () => {};

  constructor(private voice: Voice) {}

  enqueue(key: string, value: number): void {
    this.pending.delete(key);           // keep latest value, move to the back
    this.pending.set(key, value);
    if (this.timer === null) this.flush();
  }

  clear(): void { this.pending.clear(); }

  private flush(): void {
    this.timer = null;
    const out = this.voice.output;
    if (!out) { this.pending.clear(); return; }
    const { profile, inst } = this.voice;

    let bytes = 0;
    for (const [key, value] of this.pending) {
      if (bytes >= BYTES_PER_TICK) break;
      this.pending.delete(key);
      const slot = slotOf(profile, key);
      if (!slot) continue;
      for (const msg of profile.encode(slot.p, value, slot.layer, inst.channel)) {
        try { out.send(msg); } catch (err) { this.onError(err); }
        bytes += msg.length;
      }
    }
    // Hold the pacing window open after sending, so the next change waits too.
    if (bytes > 0 || this.pending.size > 0) this.timer = setTimeout(() => this.flush(), TICK_MS);
  }
}

// Runtime side of one rack slot: its MIDI ports, sender and sync state.
class Voice {
  output: MIDIOutput | null = null;
  input: MIDIInput | null = null;
  sender: ParamSender;
  programKnown = true;
  lastPcAt = -Infinity;        // when the synth last sent a Program Change
  lastTone: { values: Record<string, number>; name: string; at: number } | null = null;
  ctx: VoiceCtx = {};          // profile scratch state (last dump, timbre select)
  private dumpTimer: ReturnType<typeof setTimeout> | null = null;
  private listener = (e: Event) => {
    const data = (e as MIDIMessageEvent).data;
    if (data) this.onMessage(this, data);
  };

  constructor(
    public inst: SynthInstance,
    public profile: SynthProfile,
    private onMessage: (v: Voice, d: Uint8Array) => void,
  ) {
    this.sender = new ParamSender(this);
  }

  bindInput(inp: MIDIInput | null): void {
    if (this.input === inp) return;
    this.input?.removeEventListener('midimessage', this.listener);
    this.input = inp;
    inp?.addEventListener('midimessage', this.listener);
  }

  // Send the whole tone as one message (bulk recall, or debounced after a
  // dump-only parameter changed). Returns false if the synth has no dump.
  sendTone(): boolean {
    const dump = this.profile.toneDump;
    if (!dump) return false;
    this.sender.clear();
    if (this.dumpTimer) { clearTimeout(this.dumpTimer); this.dumpTimer = null; }
    try { this.output?.send(dump(this.inst.values, this.inst, this.ctx)); } catch { /* port gone */ }
    return true;
  }

  // Dump-only parameters: coalesce a burst of changes into one dump.
  scheduleTone(): void {
    if (this.dumpTimer) clearTimeout(this.dumpTimer);
    this.dumpTimer = setTimeout(() => { this.dumpTimer = null; this.sendTone(); }, 300);
  }

  dispose(): void {
    this.bindInput(null);
    this.sender.clear();
    if (this.dumpTimer) clearTimeout(this.dumpTimer);
  }
}

export class SynthRack {
  readonly el: HTMLElement;
  private rack: RackState;
  private voices: Voice[] = [];
  private midi: MidiManager;
  private onChange: () => void;

  private tabsRow!: HTMLElement;
  private typeSelect!: HTMLSelectElement;
  private portSelect!: HTMLSelectElement;
  private inSelect!: HTMLSelectElement;
  private chanSelect!: HTMLSelectElement;
  private warnEl!: HTMLElement;
  private stripFaders!: HTMLElement;
  private drawerTitle!: HTMLElement;
  private drawerHint!: HTMLElement;
  private drawerTop!: HTMLElement;
  private drawerBody!: HTMLElement;
  private toggleBtn!: HTMLButtonElement;

  private lcdMain: HTMLElement | null = null;
  private lcdStatus: HTMLElement | null = null;
  private groupBtns = new Map<string, HTMLButtonElement>();
  private bankBtns: HTMLButtonElement[] = [];
  private numberBtns: HTMLButtonElement[] = [];
  private nameInput!: HTMLInputElement;
  private libList!: HTMLElement;
  private selectedPatch = -1;
  private lockBtns = new Map<string, HTMLButtonElement>();
  private layerBtns: HTMLButtonElement[] = [];
  private morphFader: Fader | null = null;
  private morphInfo: { a: HTMLButtonElement; b: HTMLButtonElement } | null = null;

  // On-screen faders of the ACTIVE synth per param key (strip + programmer).
  private faders = new Map<string, Fader[]>();
  private pinButtons = new Map<string, HTMLButtonElement>();

  constructor(rack: RackState, midi: MidiManager, onChange: () => void) {
    this.rack = rack;
    this.midi = midi;
    this.onChange = onChange;
    this.el = this.build();
    this.setState(rack);
  }

  getState(): RackState { return this.rack; }

  // Replace the whole rack (restore / import) and redraw.
  setState(rack: RackState): void {
    this.voices.forEach(v => v.dispose());
    this.rack = rack;
    this.voices = rack.instances.map(i => this.makeVoice(i));
    this.selectedPatch = -1;
    this.rebuildActive();
    this.populatePorts();
    this.applyFold();
  }

  private makeVoice(inst: SynthInstance): Voice {
    const v = new Voice(inst, profileOf(inst.profile), (vv, d) => this.handleIncoming(vv, d));
    v.sender.onError = () => this.showWarning('SysEx blocked — allow SysEx for this page');
    return v;
  }

  private get voice(): Voice { return this.voices[this.rack.active]; }
  private get inst(): SynthInstance { return this.voice.inst; }
  private get profile(): SynthProfile { return this.voice.profile; }
  private get library(): Patch[] {
    return (this.rack.library[this.profile.id] ??= []);
  }

  populatePorts(): void {
    const outputs = this.midi.getOutputs();
    const inputs = this.midi.getInputs();
    // Resolve every voice's ports by name (all synths stay live, not just the
    // visible one, so background tabs keep syncing).
    for (const v of this.voices) {
      v.output = v.inst.portName ? (outputs.find(o => o.name === v.inst.portName) ?? null) : null;
      v.bindInput(v.inst.inPortName ? (inputs.find(i => i.name === v.inst.inPortName) ?? null) : null);
    }

    this.portSelect.innerHTML = '<option value="">— no output —</option>';
    for (const o of outputs) this.portSelect.appendChild(this.option(o.id, `OUT: ${o.name ?? o.id}`));
    this.portSelect.value = this.voice.output?.id ?? '';

    this.inSelect.innerHTML = '<option value="">— no input (no sync) —</option>';
    for (const i of inputs) this.inSelect.appendChild(this.option(i.id, `IN: ${i.name ?? i.id}`));
    this.inSelect.value = this.voice.input?.id ?? '';

    if (!this.midi.sysexEnabled && this.midi.isReady()) {
      this.showWarning('SysEx not permitted — only program change and CC controls work');
    }
  }

  // ── Static frame ─────────────────────────────────────────────────────────

  private build(): HTMLElement {
    const dock = document.createElement('div');
    dock.className = 'synth-dock';

    const drawer = document.createElement('div');
    drawer.className = 'synth-drawer';
    const head = document.createElement('div');
    head.className = 'pg-head';
    this.drawerTitle = document.createElement('span');
    this.drawerTitle.className = 'pg-title';
    this.drawerHint = document.createElement('span');
    this.drawerHint.className = 'pg-hint';
    const sendAll = this.button('SEND ALL', 'pg-btn', () => this.sendAll());
    sendAll.title = 'Send every parameter to the synth';
    const init = this.button('INIT', 'pg-btn', () => {
      this.applyValues(this.voice, initValues(this.profile), { send: true, bulk: true, edited: false, name: 'INIT' });
    });
    head.append(this.drawerTitle, this.drawerHint, sendAll, init);
    this.drawerTop = document.createElement('div');
    this.drawerTop.className = 'pg-body pg-top';
    this.drawerBody = document.createElement('div');
    this.drawerBody.className = 'pg-body';
    drawer.append(head, this.drawerTop, this.drawerBody);

    const strip = document.createElement('div');
    strip.className = 'synth-strip';

    const conf = document.createElement('div');
    conf.className = 'strip-conf';
    this.tabsRow = document.createElement('div');
    this.tabsRow.className = 'rack-tabs';

    this.typeSelect = document.createElement('select');
    for (const p of PROFILES) this.typeSelect.appendChild(this.option(p.id, p.name));
    this.typeSelect.addEventListener('change', () => this.changeType(this.typeSelect.value));

    this.portSelect = document.createElement('select');
    this.portSelect.addEventListener('change', () => {
      const id = this.portSelect.value;
      this.voice.output = id ? (this.midi.getOutputs().find(o => o.id === id) ?? null) : null;
      this.inst.portName = this.voice.output?.name ?? null;
      this.onChange();
    });

    this.inSelect = document.createElement('select');
    this.inSelect.title = 'MIDI IN from the synth: lets the faders follow the synth';
    this.inSelect.addEventListener('change', () => {
      const id = this.inSelect.value;
      const inp = id ? (this.midi.getInputs().find(i => i.id === id) ?? null) : null;
      this.inst.inPortName = inp?.name ?? null;
      this.voice.bindInput(inp);
      this.onChange();
    });

    this.chanSelect = document.createElement('select');
    for (let c = 1; c <= 16; c++) this.chanSelect.appendChild(this.option(String(c), `CH ${c}`));
    this.chanSelect.addEventListener('change', () => {
      this.inst.channel = parseInt(this.chanSelect.value, 10);
      this.onChange();
    });

    this.warnEl = document.createElement('div');
    this.warnEl.className = 'strip-warn';

    conf.append(this.tabsRow, this.typeSelect, this.portSelect, this.inSelect, this.chanSelect, this.warnEl);

    this.stripFaders = document.createElement('div');
    this.stripFaders.className = 'strip-faders';

    this.toggleBtn = this.button('', 'strip-toggle', () => this.setOpen(!this.rack.open));
    const hideBtn = this.button('HIDE ▼', 'strip-toggle strip-hide', () => this.setHidden(true));
    hideBtn.title = 'Fold the programmer away to give the sequencer all the room';
    const side = document.createElement('div');
    side.className = 'strip-side';
    side.append(this.toggleBtn, hideBtn);
    strip.append(conf, this.stripFaders, side);

    // Folded-away state: only a small floating tab (no layout height).
    const tab = this.button('SYNTH ▲', 'synth-tab', () => this.setHidden(false));
    tab.title = 'Show the synth programmer';

    dock.append(drawer, strip, tab);
    return dock;
  }

  // ── Per-synth content (rebuilt on tab / type switch) ─────────────────────

  private rebuildActive(): void {
    this.faders.clear();
    this.pinButtons.clear();
    this.morphFader = null;
    this.drawerTitle.textContent = `SYNTH PROGRAMMER · ${this.profile.name.toUpperCase()}`;
    this.drawerHint.textContent =
      `${this.profile.notes ? this.profile.notes + ' · ' : ''}◆ = strip · double-tap = default · Shift = fine`;
    this.typeSelect.value = this.profile.id;
    this.chanSelect.value = String(this.inst.channel);
    this.buildTabs();
    this.buildTop();
    this.buildProgrammer();
    this.buildStrip();
    this.portSelect.value = this.voice.output?.id ?? '';
    this.inSelect.value = this.voice.input?.id ?? '';
  }

  private buildTabs(): void {
    this.tabsRow.innerHTML = '';
    const counts = new Map<string, number>();
    this.voices.forEach((v, i) => {
      const n = (counts.get(v.profile.tab) ?? 0) + 1;
      counts.set(v.profile.tab, n);
      const label = n > 1 ? `${v.profile.tab} ${n}` : v.profile.tab;
      const b = this.button(label, 'rack-tab', () => this.selectTab(i));
      b.classList.toggle('active', i === this.rack.active);
      this.tabsRow.appendChild(b);
    });
    const add = this.button('+', 'rack-tab rack-add', () => this.addSynth());
    add.title = 'Add another synth';
    this.tabsRow.appendChild(add);
    if (this.voices.length > 1) {
      const del = this.button('✕', 'rack-tab rack-del', () => this.removeSynth());
      del.title = 'Remove this synth from the rack';
      this.tabsRow.appendChild(del);
    }
  }

  private selectTab(i: number): void {
    this.rack.active = i;
    this.selectedPatch = -1;
    this.rebuildActive();
    this.onChange();
  }

  private addSynth(): void {
    const inst = newInstance(this.profile);
    inst.channel = Math.min(16, this.inst.channel + 1);
    this.rack.instances.push(inst);
    this.voices.push(this.makeVoice(inst));
    this.selectTab(this.voices.length - 1);
  }

  private removeSynth(): void {
    if (this.voices.length <= 1) return;
    const [v] = this.voices.splice(this.rack.active, 1);
    v.dispose();
    this.rack.instances.splice(this.rack.active, 1);
    this.selectTab(Math.max(0, this.rack.active - 1));
  }

  // Switching synth type keeps ports + channel, everything else starts fresh.
  private changeType(id: string): void {
    const old = this.inst;
    const inst = newInstance(profileOf(id));
    inst.portName = old.portName;
    inst.inPortName = old.inPortName;
    inst.channel = old.channel;
    this.voice.dispose();
    this.rack.instances[this.rack.active] = inst;
    this.voices[this.rack.active] = this.makeVoice(inst);
    this.populatePorts();
    this.selectTab(this.rack.active);
  }

  private section(title: string, extraClass = ''): { section: HTMLElement; body: HTMLElement; band: HTMLElement } {
    const section = document.createElement('div');
    section.className = `pg-section ${extraClass}`.trim();
    const band = document.createElement('div');
    band.className = 'pg-section-title';
    band.textContent = title;
    const body = document.createElement('div');
    body.className = 'pg-cols';
    section.append(band, body);
    return { section, body, band };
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

  // PROGRAM · LIBRARY · RANDOM (+ layer selector for multi-layer synths)
  private buildTop(): void {
    this.drawerTop.innerHTML = '';
    const pl = this.profile.programs;

    const prog = this.section('PROGRAM', 'pg-stack');
    const lcd = document.createElement('div');
    lcd.className = 'pg-lcd';
    this.lcdMain = document.createElement('div');
    this.lcdMain.className = 'pg-lcd-main';
    this.lcdStatus = document.createElement('div');
    this.lcdStatus.className = 'pg-lcd-status';
    lcd.append(this.lcdMain, this.lcdStatus);
    prog.body.appendChild(lcd);

    this.groupBtns.clear();
    if (pl.groups.length > 1) {
      const groupRow = this.row();
      for (const g of pl.groups) {
        // A group press (MEMORY/PRESET, INT/CARD…) selects that group's
        // program at the current BANK/NUMBER at once, like a BANK press.
        const b = this.button(g.label, 'pg-btn pg-group', () => {
          this.inst.group = g.id;
          this.selectProgram(this.inst.number);
        });
        this.groupBtns.set(g.id, b);
        groupRow.appendChild(b);
      }
      prog.body.appendChild(groupRow);
    }

    // Keys wrap at 8 per row so 16-slot layouts stay compact.
    const keyRows = (label: string, count: number, names: string[] | undefined,
      onKey: (i: number) => void): { rows: HTMLElement[]; btns: HTMLButtonElement[] } => {
      const rows: HTMLElement[] = [];
      const btns: HTMLButtonElement[] = [];
      for (let start = 0; start < count; start += 8) {
        const r = this.row(this.tag(start === 0 ? label : ''));
        for (let i = start + 1; i <= Math.min(count, start + 8); i++) {
          const b = this.button(names?.[i - 1] ?? String(i), 'pg-key', () => onKey(i));
          btns.push(b);
          r.appendChild(b);
        }
        rows.push(r);
      }
      return { rows, btns };
    };
    // A BANK press selects that bank's program at the current NUMBER at once
    // (like the synths' own panels), so the display and faders follow.
    const banks = keyRows(pl.bankLabel, pl.banks, pl.bankNames, i => {
      this.inst.bank = i;
      this.selectProgram(this.inst.number);
    });
    const nums = keyRows(pl.numberLabel, pl.numbers, undefined, i => this.selectProgram(i));
    this.bankBtns = banks.btns;
    this.numberBtns = nums.btns;
    if (pl.banks > 1) prog.body.append(...banks.rows);
    prog.body.append(...nums.rows);

    // LIBRARY (per synth type, saved with the setup)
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

    // RANDOM
    const rand = this.section('RANDOM', 'pg-stack');
    const random = this.button('RANDOM', 'pg-btn', () => {
      this.applyValues(this.voice, randomTone(this.profile, this.inst.values, this.inst.locks),
        { send: true, bulk: true, edited: true, name: 'RANDOM' });
    });
    const vary = this.button('VARY', 'pg-btn', () => {
      this.applyValues(this.voice, varyTone(this.profile, this.inst.values, this.inst.locks),
        { send: true, bulk: true, edited: true });
    });
    random.title = 'A new random tone (locked sections are kept)';
    vary.title = 'Nudge the current tone a little';
    const lockRow = this.row();
    lockRow.classList.add('pg-wrap');
    this.lockBtns.clear();
    for (const s of sectionsOf(this.profile)) {
      const b = this.button(s, 'pg-lock', () => {
        const i = this.inst.locks.indexOf(s);
        if (i >= 0) this.inst.locks.splice(i, 1); else this.inst.locks.push(s);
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

  // Layer buttons (S1..S4 / T1 T2 + ALL), shared by programmer and strip.
  private buildLayerSection(extraClass: string): HTMLElement | null {
    const layers = this.profile.layers;
    if (!layers) return null;
    const s = this.section(this.profile.layerLabel ?? 'LAYER', `pg-stack ${extraClass}`);
    const opts = [...layers.map((name, i) => ({ name, i })), { name: 'ALL', i: -1 }];
    for (const o of opts) {
      const b = this.button(o.name, 'pg-layer', () => this.setLayer(o.i));
      b.dataset.layer = String(o.i);
      this.layerBtns.push(b);
      s.body.appendChild(b);
    }
    this.refreshLayers();
    return s.section;
  }

  private buildProgrammer(): void {
    this.drawerBody.innerHTML = '';
    this.layerBtns = [];
    const layerSec = this.buildLayerSection('');
    if (layerSec) this.drawerBody.appendChild(layerSec);
    let cols: HTMLElement | null = null;
    let current = '';
    for (const p of this.profile.params) {
      if (p.section !== current) {
        current = p.section;
        const s = this.section(p.section);
        s.band.dataset.section = p.section;
        cols = s.body;
        this.drawerBody.appendChild(s.section);
      }
      const col = document.createElement('div');
      col.className = 'pg-col';
      col.appendChild(this.makeFader(p));
      const pin = this.button('◆', 'pg-pin', () => this.togglePin(p.key));
      pin.title = 'Show on the performance strip';
      this.pinButtons.set(p.key, pin);
      col.appendChild(pin);
      cols!.appendChild(col);
    }
    this.refreshPins();
    this.refreshSectionTitles();
  }

  private buildStrip(): void {
    // Forget the old strip faders before rebuilding.
    for (const [key, list] of this.faders) {
      this.faders.set(key, list.filter(f => !this.stripFaders.contains(f.el)));
    }
    this.layerBtns = this.layerBtns.filter(b => !this.stripFaders.contains(b));
    this.stripFaders.innerHTML = '';
    this.stripFaders.appendChild(this.buildMorph());
    const layerSec = this.buildLayerSection('strip-section strip-layers');
    if (layerSec) this.stripFaders.appendChild(layerSec);

    let cols: HTMLElement | null = null;
    let current = '';
    for (const p of this.profile.params) {
      if (!this.inst.pinned.includes(p.key)) continue;
      if (p.section !== current) {
        current = p.section;
        const s = this.section(p.section, 'strip-section');
        s.band.dataset.section = p.section;
        cols = s.body;
        this.stripFaders.appendChild(s.section);
      }
      const col = document.createElement('div');
      col.className = 'pg-col';
      col.appendChild(this.makeFader(p));
      const unpin = this.button('◆', 'pg-pin active', () => this.togglePin(p.key));
      unpin.title = 'Remove from the performance strip';
      col.appendChild(unpin);
      cols!.appendChild(col);
    }
    if (this.inst.pinned.length === 0) {
      const hint = document.createElement('span');
      hint.className = 'strip-empty';
      hint.textContent = 'Open the programmer and tap ◆ to pin controls here';
      this.stripFaders.appendChild(hint);
    }
    this.refreshSectionTitles();
  }

  private buildMorph(): HTMLElement {
    const s = this.section('MORPH', 'strip-section');
    const col = document.createElement('div');
    col.className = 'pg-col';
    this.morphFader = new Fader({
      max: 127,
      value: this.inst.morph,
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

  // The layer whose values the faders show (ALL shows the first layer).
  private get viewLayer(): number { return Math.max(0, this.inst.layer); }

  private makeFader(p: ParamDef): HTMLElement {
    const f = new Fader({
      min: pmin(p),
      max: p.max,
      value: this.inst.values[sk(p, this.viewLayer)] ?? p.def,
      default: p.def,
      slotHeight: 120,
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

  // A fader moved by the user: writes the edited layer (or all layers).
  private setParam(p: ParamDef, v: number, source?: Fader): void {
    const n = this.profile.layers?.length ?? 1;
    const layers = this.inst.layer < 0 ? [...Array(n).keys()] : [this.inst.layer];
    // Distinct storage keys (ALL on a pair-shared param hits each pair once).
    for (const key of new Set(layers.map(l => sk(p, l)))) {
      this.inst.values[key] = v;
      if (p.dumpOnly) this.voice.scheduleTone();
      else this.voice.sender.enqueue(key, v);
    }
    for (const f of this.faders.get(p.key) ?? []) if (f !== source) f.setValue(v);
    if (!p.cc) this.inst.edited = true;
    this.refreshDisplay();
    this.onChange();
  }

  // Apply a set of values (patch recall, random, morph, incoming sync) to a
  // voice. Only changed values are sent, so a morph sweep sends little.
  private applyValues(
    voice: Voice,
    values: Record<string, number>,
    opts: { send: boolean; edited: boolean; name?: string; bulk?: boolean },
  ): void {
    const inst = voice.inst;
    if (opts.name !== undefined) inst.toneName = opts.name;
    // Bulk changes go out as one whole-tone dump when the synth has one.
    const asDump = opts.send && opts.bulk && !!voice.profile.toneDump;
    let dumpNeeded = false;
    for (const [key, v] of Object.entries(values)) {
      const slot = slotOf(voice.profile, key);
      if (v === inst.values[key] || !slot) continue;
      inst.values[key] = v;
      if (!opts.send || asDump) continue;
      if (slot.p.dumpOnly) dumpNeeded = true;
      else voice.sender.enqueue(key, v);
    }
    if (asDump) voice.sendTone();
    else if (dumpNeeded) voice.scheduleTone();
    inst.edited = opts.edited;
    if (voice === this.voice) {
      this.refreshFaders();
      this.refreshDisplay();
    }
    this.onChange();
  }

  private refreshFaders(): void {
    for (const p of this.profile.params) {
      const v = this.inst.values[sk(p, this.viewLayer)] ?? p.def;
      for (const f of this.faders.get(p.key) ?? []) f.setValue(v);
    }
  }

  private sendAll(): void {
    if (!this.voice.sendTone()) {
      for (const [key, v] of Object.entries(this.inst.values)) {
        if (!slotOf(this.profile, key)?.p.dumpOnly) this.voice.sender.enqueue(key, v);
      }
    }
    this.setStatus('Sent all parameters');
  }

  // ── Layers ───────────────────────────────────────────────────────────────

  private setLayer(l: number): void {
    this.inst.layer = l;
    this.refreshLayers();
    this.refreshFaders();
    this.refreshSectionTitles();
    this.onChange();
  }

  private refreshLayers(): void {
    for (const b of this.layerBtns) b.classList.toggle('active', Number(b.dataset.layer) === this.inst.layer);
  }

  // Layered sections show which layer the faders edit ("FILTER · S2").
  private refreshSectionTitles(): void {
    const layers = this.profile.layers;
    const layered = new Set(this.profile.params.filter(p => p.layered).map(p => p.section));
    const suffix = !layers ? '' : this.inst.layer < 0 ? ' · ALL' : ` · ${layers[this.inst.layer]}`;
    for (const band of this.el.querySelectorAll<HTMLElement>('.pg-section-title[data-section]')) {
      const s = band.dataset.section!;
      band.textContent = layered.has(s) ? s + suffix : s;
    }
  }

  // ── Program change ───────────────────────────────────────────────────────

  private selectProgram(number: number): void {
    const voice = this.voice;
    const inst = this.inst;
    inst.number = number;
    voice.sender.clear();
    if (voice.output) {
      for (const msg of this.profile.programs.messages(inst.group, inst.bank, number, inst.channel)) {
        try { voice.output.send(msg); } catch { /* port gone */ }
      }
    }
    voice.programKnown = false;
    inst.toneName = '';
    inst.edited = false;
    const req = this.profile.dumpRequest;
    const learned = req ? undefined : inst.tones[this.profile.programs.format(inst.group, inst.bank, number)];
    if (learned) {
      // No dump request exists: restore the tone learned earlier from the synth.
      voice.programKnown = true;
      this.applyValues(voice, learned.values, { send: false, edited: false, name: learned.name });
      this.refreshProgram();
      this.setStatus('Program sent — tone restored from learned data');
      this.onChange();
      return;
    }
    this.refreshProgram();
    if (req && voice.output && voice.input) {
      // Ask the synth for the new tone so the faders follow automatically.
      setTimeout(() => { try { voice.output?.send(req(inst)); } catch { /* ignore */ } }, 250);
      this.setStatus('Program sent — requesting tone data…');
    } else if (voice.input) {
      this.setStatus('Program sent — select it once on the synth to learn it');
    } else {
      this.setStatus('Program sent — faders not synced (no MIDI IN)');
    }
    this.onChange();
  }

  private refreshProgram(): void {
    for (const [g, b] of this.groupBtns) b.classList.toggle('active', g === this.inst.group);
    this.bankBtns.forEach((b, i) => b.classList.toggle('active', i + 1 === this.inst.bank));
    this.numberBtns.forEach((b, i) => b.classList.toggle('active', i + 1 === this.inst.number));
    this.refreshDisplay();
  }

  private refreshDisplay(): void {
    if (!this.lcdMain) return;
    const loc = this.profile.programs.format(this.inst.group, this.inst.bank, this.inst.number);
    const name = this.inst.toneName || (this.voice.programKnown ? '' : '?');
    this.lcdMain.textContent = `${loc}${this.inst.edited ? '*' : ' '} ${name}`;
  }

  private setStatus(text: string): void {
    if (this.lcdStatus) this.lcdStatus.textContent = text;
  }

  // ── MIDI IN sync ─────────────────────────────────────────────────────────

  // Data from a synth updates its faders WITHOUT sending anything back.
  private handleIncoming(voice: Voice, d: Uint8Array): void {
    const inst = voice.inst;
    if ((d[0] & 0xf0) === 0xc0 && (d[0] & 0x0f) === inst.channel - 1 && d.length >= 2) {
      const pos = voice.profile.programs.fromProgram(d[1]);
      if (!pos) return;
      inst.group = pos.group;
      inst.bank = pos.bank;
      inst.number = pos.number;
      voice.lastPcAt = performance.now();
      // The tone arrived just before its Program Change: learn it now.
      const t = voice.lastTone;
      voice.lastTone = null;
      if (t && voice.lastPcAt - t.at < LEARN_WINDOW_MS) this.learnTone(voice, t.values, t.name);
      if (voice === this.voice) this.refreshProgram();
      this.onChange();
      return;
    }
    const msg: Incoming | null = voice.profile.parse(d, inst.channel, voice.ctx);
    if (!msg) return;
    if (msg.type === 'tone') {
      voice.programKnown = true;
      const name = msg.name || 'FROM SYNTH';
      this.applyValues(voice, msg.values, { send: false, edited: false, name });
      if (voice === this.voice) this.setStatus('Synced from synth');
      const now = performance.now();
      if (now - voice.lastPcAt < LEARN_WINDOW_MS) {
        voice.lastTone = null;
        this.learnTone(voice, msg.values, name);
      } else {
        voice.lastTone = { values: { ...msg.values }, name, at: now };
      }
    } else {
      this.applyValues(voice, { [msg.sk]: msg.value }, { send: false, edited: true });
    }
  }

  // Remember a tone the synth sent for its current location. Only for synths
  // without a dump request; the others are asked on every program change.
  private learnTone(voice: Voice, values: Record<string, number>, name: string): void {
    if (voice.profile.dumpRequest) return;
    const inst = voice.inst;
    const loc = voice.profile.programs.format(inst.group, inst.bank, inst.number);
    inst.tones[loc] = { name, values: { ...values } };
    if (voice === this.voice) this.setStatus(`Synced from synth — learned ${loc}`);
    this.onChange();
  }

  // ── Library ──────────────────────────────────────────────────────────────

  private savePatch(): void {
    const name = (this.nameInput.value.trim() || this.inst.toneName || 'PATCH').slice(0, 24);
    const patch: Patch = { name, values: { ...this.inst.values } };
    const lib = this.library;
    const i = lib.findIndex(p => p.name === name);
    if (i >= 0) lib[i] = patch; else lib.push(patch);
    this.selectedPatch = i >= 0 ? i : lib.length - 1;
    this.inst.toneName = name;
    this.inst.edited = false;
    this.nameInput.value = '';
    this.refreshLibrary();
    this.refreshDisplay();
    this.setStatus(`Saved "${name}"`);
    this.onChange();
  }

  private deletePatch(): void {
    const lib = this.library;
    if (this.selectedPatch < 0 || this.selectedPatch >= lib.length) {
      this.setStatus('Tap a patch first, then DELETE');
      return;
    }
    const [gone] = lib.splice(this.selectedPatch, 1);
    this.selectedPatch = -1;
    this.refreshLibrary();
    this.setStatus(`Deleted "${gone.name}"`);
    this.onChange();
  }

  private loadPatch(i: number): void {
    const patch = this.library[i];
    if (!patch) return;
    this.selectedPatch = i;
    this.voice.programKnown = true;
    this.applyValues(this.voice, patch.values, { send: true, bulk: true, edited: false, name: patch.name });
    this.refreshLibrary();
    this.setStatus(`Loaded "${patch.name}"`);
  }

  private refreshLibrary(): void {
    this.libList.innerHTML = '';
    const lib = this.library;
    if (lib.length === 0) {
      this.libList.innerHTML = '<span class="pg-empty">No patches yet — tweak a sound and press SAVE</span>';
      return;
    }
    lib.forEach((p, i) => {
      const chip = this.button(p.name, 'pg-chip', () => this.loadPatch(i));
      chip.classList.toggle('active', i === this.selectedPatch);
      this.libList.appendChild(chip);
    });
  }

  private refreshLocks(): void {
    for (const [s, b] of this.lockBtns) b.classList.toggle('active', this.inst.locks.includes(s));
  }

  // ── Morph ────────────────────────────────────────────────────────────────

  private setMorphSlot(slot: 'A' | 'B'): void {
    const patch: Patch = { name: this.inst.toneName || slot, values: { ...this.inst.values } };
    if (slot === 'A') this.inst.morphA = patch; else this.inst.morphB = patch;
    this.inst.morph = slot === 'A' ? 0 : 127;
    this.morphFader?.setValue(this.inst.morph);
    this.refreshMorph();
    this.setStatus(`Morph ${slot} = "${patch.name}"`);
    this.onChange();
  }

  private setMorph(v: number): void {
    this.inst.morph = v;
    const { morphA: a, morphB: b } = this.inst;
    if (!a || !b) {
      this.setStatus('Set morph A and B in the LIBRARY first');
      this.onChange();
      return;
    }
    const name = v === 0 ? a.name : v === 127 ? b.name : `${a.name} ⇄ ${b.name}`;
    this.applyValues(this.voice, morphTone(this.profile, a, b, v / 127),
      { send: true, edited: v !== 0 && v !== 127, name });
  }

  private jumpMorph(v: number): void {
    this.morphFader?.setValue(v);
    this.setMorph(v);
  }

  private refreshMorph(): void {
    if (!this.morphInfo) return;
    const { morphA: a, morphB: b } = this.inst;
    this.morphInfo.a.textContent = `A  ${a ? a.name : '—'}`;
    this.morphInfo.b.textContent = `B  ${b ? b.name : '—'}`;
    this.morphFader?.el.classList.toggle('disabled', !a || !b);
  }

  // ── Pins / fold / misc ───────────────────────────────────────────────────

  private togglePin(key: string): void {
    const i = this.inst.pinned.indexOf(key);
    if (i >= 0) this.inst.pinned.splice(i, 1);
    else this.inst.pinned.push(key);
    this.refreshPins();
    this.buildStrip();
    this.onChange();
  }

  private refreshPins(): void {
    for (const [key, btn] of this.pinButtons) btn.classList.toggle('active', this.inst.pinned.includes(key));
  }

  private applyFold(): void {
    this.el.classList.toggle('open', this.rack.open);
    this.el.classList.toggle('folded', this.rack.hidden);
    this.toggleBtn.textContent = this.rack.open ? 'PROGRAMMER ▼' : 'PROGRAMMER ▲';
  }

  private setOpen(open: boolean): void {
    this.rack.open = open;
    this.applyFold();
    this.onChange();
  }

  private setHidden(hidden: boolean): void {
    this.rack.hidden = hidden;
    if (hidden) this.rack.open = false;   // reopening shows the strip first
    this.applyFold();
    this.onChange();
  }

  private showWarning(text: string): void {
    this.warnEl.textContent = text;
  }

  private option(value: string, text: string): HTMLOptionElement {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = text;
    return o;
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
