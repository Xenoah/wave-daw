import { afterEach, describe, expect, it, vi } from 'vitest';
import { Engine, audibleContextTime } from '../src/audio/engine';
import { defaultProject } from '../src/model';

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function engineWithDeferredResume(resumes: Deferred[]) {
  const engine = Object.create(Engine.prototype) as Engine & Record<string, unknown>;
  const scheduleOverlapping = vi.fn();
  const tick = vi.fn();
  Object.assign(engine, {
    ctx: {
      currentTime: 10,
      outputLatency: 0,
      resume: vi.fn(() => {
        const next = deferred();
        resumes.push(next);
        return next.promise;
      }),
    },
    project: defaultProject(),
    cb: { onStop: vi.fn() },
    playing: false,
    startTime: 0,
    startBeat: 0,
    schedBeat: 0,
    schedTime: 0,
    timer: null,
    playRequest: 0,
    sources: [],
    voices: [],
    liveVoices: new Map(),
    scheduleOverlapping,
    tick,
  });
  return { engine, scheduleOverlapping, tick };
}

afterEach(() => vi.unstubAllGlobals());

describe('audible transport clock', () => {
  it('maps the latest output timestamp to the current performance time', () => {
    const time = audibleContextTime({
      currentTime: 12,
      outputLatency: 0.2,
      getOutputTimestamp: () => ({ contextTime: 11.4, performanceTime: 1000 }),
    }, 1200);
    expect(time).toBeCloseTo(11.6, 8);
  });

  it('falls back to output latency and never runs ahead of currentTime', () => {
    expect(audibleContextTime({ currentTime: 12, outputLatency: 0.2 }, 0)).toBeCloseTo(11.8, 8);
    expect(audibleContextTime({
      currentTime: 12,
      getOutputTimestamp: () => ({ contextTime: 11.9, performanceTime: 1000 }),
    }, 1300)).toBe(12);
  });

  it('does not move behind a requested seek while playback is in its scheduling lead', () => {
    const engine = Object.create(Engine.prototype) as Engine & Record<string, unknown>;
    Object.assign(engine, {
      ctx: { currentTime: 10, outputLatency: 0.1 },
      project: defaultProject(),
      playing: true,
      startBeat: 8,
      startTime: 10.06,
    });
    expect(engine.playheadBeats()).toBe(8);
  });
});

describe('async seek ordering', () => {
  it('starts only the newest position after rapid seeks during resume', async () => {
    const resumes: Deferred[] = [];
    const { engine, scheduleOverlapping, tick } = engineWithDeferredResume(resumes);
    vi.stubGlobal('window', { setInterval: vi.fn(() => 7) });

    const firstPlay = engine.play(1);
    engine.setPlayhead(4);
    engine.setPlayhead(8);
    expect(resumes).toHaveLength(3);

    // Resolve out of order to model delayed browser resume promises.
    resumes[1].resolve();
    resumes[0].resolve();
    await Promise.resolve();
    expect(scheduleOverlapping).not.toHaveBeenCalled();

    resumes[2].resolve();
    await firstPlay;
    await Promise.resolve();
    expect(scheduleOverlapping).toHaveBeenCalledTimes(1);
    expect(scheduleOverlapping).toHaveBeenCalledWith(8, 10.06);
    expect(tick).toHaveBeenCalledTimes(1);
    expect(engine.playheadBeats()).toBe(8);
  });

  it('does not start a pending play after stop', async () => {
    const resumes: Deferred[] = [];
    const { engine, scheduleOverlapping } = engineWithDeferredResume(resumes);
    vi.stubGlobal('window', { setInterval: vi.fn(() => 7) });

    const pending = engine.play(3);
    engine.stop();
    resumes[0].resolve();
    await pending;

    expect(engine.playing).toBe(false);
    expect(scheduleOverlapping).not.toHaveBeenCalled();
    expect(engine.playheadBeats()).toBe(3);
  });
});
