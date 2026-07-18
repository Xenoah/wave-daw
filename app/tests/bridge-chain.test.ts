import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  autoParamRange,
  defaultTrack,
  parseVstAutoParam,
  vstAutoParam,
} from '../src/model';
import type { AutoParam } from '../src/model';
import { BridgeClient, BridgeTrackNode, bridgeBake } from '../src/bridge/client';
import { collectBridgeParameterEvents } from '../src/audio/render';

afterEach(() => vi.unstubAllGlobals());

describe('VST automation model keys', () => {
  it('round-trips a stable slot id even when it contains colons', () => {
    const key = vstAutoParam('track:slot:stable', 4_294_967_295);
    expect(key).toBe('vst:track:slot:stable:4294967295');
    expect(parseVstAutoParam(key)).toEqual({ slotId: 'track:slot:stable', parameterId: 4_294_967_295 });
  });

  it('rejects malformed keys and describes known VST parameters as normalized values', () => {
    expect(parseVstAutoParam('gain')).toBeNull();
    expect(parseVstAutoParam('vst::12' as AutoParam)).toBeNull();
    expect(parseVstAutoParam('vst:slot:-1' as AutoParam)).toBeNull();
    expect(parseVstAutoParam('vst:slot:1.5' as AutoParam)).toBeNull();

    const track = defaultTrack('midi', 0);
    track.bridgeSlots.push({
      id: 'slot', pluginId: 'plug', name: 'Synth', kind: 'instrument', bypass: false,
      parameters: [{ id: 7, title: 'Cutoff', units: 'Hz', defaultNormalized: 0.25, stepCount: 0, flags: 1 }],
    });
    expect(autoParamRange(vstAutoParam('slot', 7), track)).toMatchObject({
      label: 'Synth · Cutoff (Hz)', min: 0, max: 1, def: 0.25,
    });
  });

  it('converts VST lanes to interpolated block-positioned offline events', () => {
    const track = defaultTrack('midi', 0);
    track.bridgeSlots.push(
      { id: 'instrument', pluginId: 'a', name: 'A', kind: 'instrument', bypass: false },
      { id: 'effect', pluginId: 'b', name: 'B', kind: 'fx', bypass: false },
    );
    track.automation.push({
      id: 'lane', param: vstAutoParam('effect', 42), enabled: true,
      points: [{ beat: 0, value: 0.2 }, { beat: 4, value: 0.8 }],
    });
    expect(collectBridgeParameterEvents(track, 120, 512, 1536)).toEqual([
      { sample: 0, pluginIndex: 1, paramId: 42, value: 0.2 },
      { sample: 512, pluginIndex: 1, paramId: 42, value: 0.5 },
      { sample: 1024, pluginIndex: 1, paramId: 42, value: 0.8 },
    ]);
  });
});

describe('Bridge process packet', () => {
  it('encodes op=4 MIDI, parameter events, and planar audio at the Rust decoder offsets', () => {
    const send = vi.fn();
    vi.stubGlobal('WebSocket', { OPEN: 1 });
    const client = new BridgeClient();
    client.ws = { readyState: 1, send } as unknown as WebSocket;

    client.sendProcess(
      0x12345678, 9,
      new Float32Array([1.25, -2.5]), new Float32Array([3.75, -4.5]),
      [{ off: 17, kind: 1, pitch: 64, vel: 100 }], true, 1234.5,
      [
        { pluginIndex: 2, off: 11, paramId: 0x89abcdef, value: -0.5 },
        { pluginIndex: 3, off: 12, paramId: 42, value: 1.5 },
      ],
    );

    const buffer = send.mock.calls[0][0] as ArrayBuffer;
    const view = new DataView(buffer);
    expect(buffer.byteLength).toBe(28 + 8 + 40 + 16);
    expect(view.getUint8(0)).toBe(4);
    expect(view.getUint8(1)).toBe(1);
    expect(view.getUint16(2, true)).toBe(1);
    expect(view.getUint32(4, true)).toBe(0x12345678);
    expect(view.getUint32(8, true)).toBe(9);
    expect(view.getUint32(12, true)).toBe(2);
    expect(view.getFloat64(16, true)).toBe(1234.5);
    expect(view.getUint16(24, true)).toBe(2);

    expect(view.getUint32(28, true)).toBe(17);
    expect([...new Uint8Array(buffer, 32, 4)]).toEqual([1, 64, 100, 0]);
    expect(view.getUint16(36, true)).toBe(2);
    expect(view.getUint16(38, true)).toBe(0);
    expect(view.getUint32(40, true)).toBe(11);
    expect(view.getUint32(44, true)).toBe(0x89abcdef);
    expect(view.getFloat64(48, true)).toBe(0);
    expect(view.getUint16(56, true)).toBe(3);
    expect(view.getUint32(60, true)).toBe(12);
    expect(view.getUint32(64, true)).toBe(42);
    expect(view.getFloat64(68, true)).toBe(1);
    expect([...new Float32Array(buffer, 76, 4)]).toEqual([1.25, -2.5, 3.75, -4.5]);
  });
});

describe('BridgeTrackNode parameter queue', () => {
  it('sorts, clamps, and defers an event exactly on the 512-frame boundary', () => {
    class FakeWorkletNode {
      port = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage: vi.fn() };
      disconnect() {}
    }
    vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
    const sent = vi.fn();
    const fakeClient = {
      onProcessResult: vi.fn(),
      sendProcess: sent,
    } as unknown as BridgeClient;
    const ctx = { sampleRate: 100, currentTime: 10 } as AudioContext;
    const bridgeNode = new BridgeTrackNode(ctx, fakeClient, 77);

    bridgeNode.parameterEvent(1, 10, 2, 15.12); // sample 512: next block, offset 0
    bridgeNode.parameterEvent(0, 9, -1, 10.5);  // sample 50: first block
    const port = (bridgeNode.node as unknown as FakeWorkletNode).port;
    const block = { cmd: 'in', l: new Float32Array(512), r: new Float32Array(512) };
    port.onmessage!({ data: block });
    port.onmessage!({ data: block });

    expect(sent).toHaveBeenCalledTimes(2);
    expect(sent.mock.calls[0][7]).toEqual([{ off: 50, pluginIndex: 0, paramId: 9, value: 0 }]);
    expect(sent.mock.calls[1][7]).toEqual([{ off: 0, pluginIndex: 1, paramId: 10, value: 1 }]);
  });
});

describe('multi-chain offline bake', () => {
  it('creates the complete chain, restores states/bypass, and chunks MIDI and parameter events', async () => {
    let resultHandler: ((l: Float32Array, r: Float32Array, seq: number) => void) | null = null;
    const fakeClient = {
      createChain: vi.fn(async () => ({ instance: 41, latency: 0, plugins: [] })),
      setChainState: vi.fn(async () => undefined),
      setPluginBypass: vi.fn(async () => undefined),
      onProcessResult: vi.fn((_instance: number, fn: typeof resultHandler) => { resultHandler = fn; }),
      sendProcess: vi.fn((_instance: number, seq: number, l: Float32Array, r: Float32Array) => resultHandler?.(l, r, seq)),
      destroyInstance: vi.fn(async () => undefined),
    } as unknown as BridgeClient;
    const left = Float32Array.from({ length: 600 }, (_, i) => i / 600);
    const right = Float32Array.from({ length: 600 }, (_, i) => -i / 600);

    const output = await bridgeBake(
      fakeClient,
      [
        { pluginId: 'instrument', state: 'state-a', bypass: false },
        { pluginId: 'effect', state: 'state-b', bypass: true },
      ],
      100,
      [left, right],
      [{ pitch: 60, velocity: 0.5, startSec: 0.1, endSec: 5.2 }],
      [
        { sample: 10, pluginIndex: 0, paramId: 1, value: 0.25 },
        { sample: 520, pluginIndex: 1, paramId: 2, value: 0.75 },
      ],
    );

    expect(fakeClient.createChain).toHaveBeenCalledWith(['instrument', 'effect'], 100);
    expect(fakeClient.setChainState).toHaveBeenCalledWith(41, ['state-a', 'state-b']);
    expect(fakeClient.setPluginBypass).toHaveBeenCalledWith(41, 1, true);
    expect(fakeClient.sendProcess).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fakeClient.sendProcess).mock.calls[0][4]).toEqual([{ off: 10, kind: 1, pitch: 60, vel: 64 }]);
    expect(vi.mocked(fakeClient.sendProcess).mock.calls[0][7]).toEqual([{ off: 10, pluginIndex: 0, paramId: 1, value: 0.25 }]);
    expect(vi.mocked(fakeClient.sendProcess).mock.calls[1][4]).toEqual([{ off: 8, kind: 0, pitch: 60, vel: 0 }]);
    expect(vi.mocked(fakeClient.sendProcess).mock.calls[1][7]).toEqual([{ off: 8, pluginIndex: 1, paramId: 2, value: 0.75 }]);
    expect(Array.from(output[0])).toEqual(Array.from(left));
    expect(Array.from(output[1])).toEqual(Array.from(right));
    expect(fakeClient.destroyInstance).toHaveBeenCalledWith(41);
  });
});
