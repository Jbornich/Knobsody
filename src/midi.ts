export class MidiManager {
  private access: MIDIAccess | null = null;
  private changeListeners: Array<() => void> = [];

  static isSupported(): boolean {
    return 'requestMIDIAccess' in navigator;
  }

  // True when the browser granted SysEx (needed for Alpha Juno tone params).
  sysexEnabled = false;

  isReady(): boolean { return this.access !== null; }

  // Ask for SysEx (the Alpha Juno programmer needs it). If the user or browser
  // refuses, fall back to plain MIDI so the sequencer still works.
  async init(): Promise<void> {
    try {
      this.access = await navigator.requestMIDIAccess({ sysex: true });
      this.sysexEnabled = true;
    } catch {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
      this.sysexEnabled = false;
    }
    this.access.onstatechange = () => {
      this.changeListeners.forEach(fn => fn());
    };
  }

  getOutputs(): MIDIOutput[] {
    if (!this.access) return [];
    const result: MIDIOutput[] = [];
    this.access.outputs.forEach(o => result.push(o));
    return result;
  }

  getInputs(): MIDIInput[] {
    if (!this.access) return [];
    const result: MIDIInput[] = [];
    this.access.inputs.forEach(i => result.push(i));
    return result;
  }

  getOutputByName(name: string): MIDIOutput | null {
    if (!this.access) return null;
    for (const o of this.access.outputs.values()) {
      if (o.name === name) return o;
    }
    return null;
  }

  onStateChange(fn: () => void): void {
    this.changeListeners.push(fn);
  }
}
