/** PC keyboard to MIDI-note input, using the common DAW computer-keyboard layout. */

export const COMPUTER_KEYBOARD_MIN_OCTAVE = -1;
export const COMPUTER_KEYBOARD_MAX_OCTAVE = 8;
export const COMPUTER_KEYBOARD_DEFAULT_OCTAVE = 4;

export const COMPUTER_KEYBOARD_NOTE_OFFSETS: Readonly<Record<string, number>> = Object.freeze({
  KeyA: 0,
  KeyW: 1,
  KeyS: 2,
  KeyE: 3,
  KeyD: 4,
  KeyF: 5,
  KeyT: 6,
  KeyG: 7,
  KeyY: 8,
  KeyH: 9,
  KeyU: 10,
  KeyJ: 11,
  KeyK: 12,
  KeyO: 13,
  KeyL: 14,
  KeyP: 15,
  Semicolon: 16,
});

export interface ComputerKeyboardEvent {
  code: string;
  repeat?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

export interface ComputerKeyboardCallbacks<T> {
  getTarget(): T | null;
  noteOn(target: T, pitch: number, velocity: number): void;
  noteOff(target: T, pitch: number): void;
  activePitchesChanged?(pitches: ReadonlySet<number>): void;
  octaveChanged?(octave: number): void;
}

interface ActiveNote<T> {
  target: T;
  pitch: number;
}

export function computerKeyboardPitch(code: string, octave = COMPUTER_KEYBOARD_DEFAULT_OCTAVE): number | null {
  const offset = COMPUTER_KEYBOARD_NOTE_OFFSETS[code];
  if (offset === undefined) return null;
  const safeOctave = Math.max(COMPUTER_KEYBOARD_MIN_OCTAVE, Math.min(COMPUTER_KEYBOARD_MAX_OCTAVE, octave));
  return (safeOctave + 1) * 12 + offset;
}

export function isTextEntryTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && !!(el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
}

/**
 * Tracks held physical keys so key repeat cannot retrigger notes and every note
 * is released on the same track on which it started.
 */
export class ComputerKeyboardInput<T> {
  octave = COMPUTER_KEYBOARD_DEFAULT_OCTAVE;
  private active = new Map<string, ActiveNote<T>>();

  constructor(private callbacks: ComputerKeyboardCallbacks<T>) {}

  handleKeyDown(event: ComputerKeyboardEvent): boolean {
    if (event.ctrlKey || event.metaKey || event.altKey) return false;

    const isOctaveControl = event.code === 'KeyZ' || event.code === 'KeyX';
    const pitch = computerKeyboardPitch(event.code, this.octave);
    if (!isOctaveControl && pitch === null) return false;

    const target = this.callbacks.getTarget();
    if (!target) return false;

    if (isOctaveControl) {
      if (!event.repeat) {
        const direction = event.code === 'KeyX' ? 1 : -1;
        const next = Math.max(COMPUTER_KEYBOARD_MIN_OCTAVE, Math.min(COMPUTER_KEYBOARD_MAX_OCTAVE, this.octave + direction));
        if (next !== this.octave) {
          this.octave = next;
          this.callbacks.octaveChanged?.(this.octave);
        }
      }
      return true;
    }

    if (event.repeat || this.active.has(event.code)) return true;
    const note = { target, pitch: pitch! };
    this.active.set(event.code, note);
    this.callbacks.noteOn(note.target, note.pitch, 0.9);
    this.notifyActivePitches();
    return true;
  }

  handleKeyUp(code: string): boolean {
    const note = this.active.get(code);
    if (!note) return false;
    this.active.delete(code);
    this.callbacks.noteOff(note.target, note.pitch);
    this.notifyActivePitches();
    return true;
  }

  releaseAll(): void {
    if (!this.active.size) return;
    for (const note of this.active.values()) this.callbacks.noteOff(note.target, note.pitch);
    this.active.clear();
    this.notifyActivePitches();
  }

  private notifyActivePitches(): void {
    this.callbacks.activePitchesChanged?.(new Set([...this.active.values()].map(note => note.pitch)));
  }
}
