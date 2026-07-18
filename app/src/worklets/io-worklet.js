// AudioWorklet processors: recorder (capture input PCM) and bridge-io
// (stream audio through the native bridge with a jitter buffer).

class RecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.active = false;
    this.port.onmessage = (e) => {
      if (e.data.cmd === 'start') this.active = true;
      else if (e.data.cmd === 'stop') this.active = false;
    };
  }
  process(inputs, outputs) {
    const input = inputs[0];
    if (this.active && input && input.length && input[0].length) {
      // copy: the engine concatenates chunks on stop
      this.port.postMessage(input.map((ch) => new Float32Array(ch)));
    }
    // pass through for optional monitoring
    const out = outputs[0];
    if (input && out) {
      for (let c = 0; c < out.length; c++) {
        const src = input[Math.min(c, input.length - 1)];
        if (src) out[c].set(src);
      }
    }
    return true;
  }
}

/**
 * bridge-io: sends input blocks to main thread (which forwards them to the
 * native bridge over WebSocket) and plays back returned processed audio from
 * a ring buffer, delayed by a fixed jitter-buffer latency.
 */
class BridgeIoProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const ringSec = (options && options.processorOptions && options.processorOptions.ringSec) || 2.0;
    this.ringLen = Math.ceil(sampleRate * ringSec / 128) * 128;
    this.ringL = new Float32Array(this.ringLen);
    this.ringR = new Float32Array(this.ringLen);
    this.writePos = 0;
    this.readPos = 0;
    this.buffered = 0;
    this.targetLatency = (options && options.processorOptions && options.processorOptions.latencyFrames) || 4096;
    this.started = false;
    this.seq = 0;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d.cmd === 'out') {
        const l = d.l, r = d.r;
        for (let i = 0; i < l.length; i++) {
          this.ringL[this.writePos] = l[i];
          this.ringR[this.writePos] = r[i];
          this.writePos = (this.writePos + 1) % this.ringLen;
        }
        this.buffered += l.length;
        if (this.buffered > this.ringLen) { // overflow: drop oldest
          const drop = this.buffered - this.ringLen;
          this.readPos = (this.readPos + drop) % this.ringLen;
          this.buffered = this.ringLen;
        }
      } else if (d.cmd === 'reset') {
        this.writePos = 0; this.readPos = 0; this.buffered = 0; this.started = false;
      }
    };
  }
  process(inputs, outputs) {
    const input = inputs[0];
    const nFrames = outputs[0][0].length;
    // ship input upstream (stereo)
    const l = new Float32Array(nFrames);
    const r = new Float32Array(nFrames);
    if (input && input.length) {
      l.set(input[0].subarray(0, nFrames));
      r.set((input[1] || input[0]).subarray(0, nFrames));
    }
    this.port.postMessage({ cmd: 'in', seq: this.seq++, l, r }, [l.buffer, r.buffer]);
    // play returned audio once we have the jitter buffer filled
    const out = outputs[0];
    if (!this.started && this.buffered >= this.targetLatency) this.started = true;
    if (this.started && this.buffered >= nFrames) {
      for (let i = 0; i < nFrames; i++) {
        out[0][i] = this.ringL[this.readPos];
        if (out[1]) out[1][i] = this.ringR[this.readPos];
        this.readPos = (this.readPos + 1) % this.ringLen;
      }
      this.buffered -= nFrames;
    } else {
      for (let c = 0; c < out.length; c++) out[c].fill(0);
    }
    return true;
  }
}

registerProcessor('recorder', RecorderProcessor);
registerProcessor('bridge-io', BridgeIoProcessor);
