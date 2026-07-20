import { describe, expect, it, vi } from 'vitest';
import {
  ComputerKeyboardInput, computerKeyboardPitch, isTextEntryTarget,
} from '../src/ui/computer-keyboard';

describe('computer keyboard pitch layout', () => {
  it('maps the white and black key rows from C4', () => {
    expect(computerKeyboardPitch('KeyA')).toBe(60);
    expect(computerKeyboardPitch('KeyW')).toBe(61);
    expect(computerKeyboardPitch('KeyJ')).toBe(71);
    expect(computerKeyboardPitch('KeyK')).toBe(72);
    expect(computerKeyboardPitch('Semicolon')).toBe(76);
    expect(computerKeyboardPitch('KeyQ')).toBeNull();
  });

  it('maps the same layout at another octave and clamps to MIDI range', () => {
    expect(computerKeyboardPitch('KeyA', 3)).toBe(48);
    expect(computerKeyboardPitch('KeyA', -20)).toBe(0);
    expect(computerKeyboardPitch('Semicolon', 20)).toBe(124);
  });
});

describe('computer keyboard note lifecycle', () => {
  it('supports polyphony, ignores repeat, and releases notes on their original target', () => {
    const synth = { id: 'synth' };
    const otherSynth = { id: 'other-synth' };
    let selected = synth;
    const noteOn = vi.fn();
    const noteOff = vi.fn();
    const pitches: number[][] = [];
    const keyboard = new ComputerKeyboardInput({
      getTarget: () => selected,
      noteOn,
      noteOff,
      activePitchesChanged: active => pitches.push([...active]),
    });

    expect(keyboard.handleKeyDown({ code: 'KeyA' })).toBe(true);
    keyboard.handleKeyDown({ code: 'KeyA', repeat: true });
    keyboard.handleKeyDown({ code: 'KeyD' });
    expect(noteOn.mock.calls).toEqual([[synth, 60, 0.9], [synth, 64, 0.9]]);
    expect(pitches.at(-1)).toEqual([60, 64]);

    selected = otherSynth;
    expect(keyboard.handleKeyUp('KeyA')).toBe(true);
    expect(noteOff).toHaveBeenCalledWith(synth, 60);
    keyboard.releaseAll();
    expect(noteOff).toHaveBeenCalledWith(synth, 64);
    expect(pitches.at(-1)).toEqual([]);
  });

  it('changes octaves once per press and leaves modified shortcuts alone', () => {
    const synth = { id: 'synth' };
    const noteOn = vi.fn();
    const octaveChanged = vi.fn();
    const keyboard = new ComputerKeyboardInput({
      getTarget: () => synth,
      noteOn,
      noteOff: vi.fn(),
      octaveChanged,
    });

    keyboard.handleKeyDown({ code: 'KeyX' });
    keyboard.handleKeyDown({ code: 'KeyX', repeat: true });
    keyboard.handleKeyDown({ code: 'KeyA' });
    expect(octaveChanged).toHaveBeenCalledOnce();
    expect(octaveChanged).toHaveBeenCalledWith(5);
    expect(noteOn).toHaveBeenCalledWith(synth, 72, 0.9);
    expect(keyboard.handleKeyDown({ code: 'KeyS', ctrlKey: true })).toBe(false);
  });
});

describe('text-entry protection', () => {
  it('recognizes form fields and editable elements', () => {
    expect(isTextEntryTarget({ tagName: 'INPUT' } as HTMLElement)).toBe(true);
    expect(isTextEntryTarget({ tagName: 'TEXTAREA' } as HTMLElement)).toBe(true);
    expect(isTextEntryTarget({ tagName: 'DIV', isContentEditable: true } as HTMLElement)).toBe(true);
    expect(isTextEntryTarget({ tagName: 'CANVAS' } as HTMLElement)).toBe(false);
  });
});
