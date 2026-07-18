// End-to-end smoke test for the Bridge v2 WebSocket protocol using installed
// Vital and TH3 plug-ins. Missing plug-ins are treated as a documented skip.

const url = process.argv[2] || 'ws://127.0.0.1:17890';
const ws = new WebSocket(url);
ws.binaryType = 'arraybuffer';

let nextId = 1;
const pending = new Map();
let processReply = null;

ws.onmessage = (event) => {
  if (typeof event.data === 'string') {
    const message = JSON.parse(event.data);
    const handler = pending.get(message.id);
    if (!handler) return;
    pending.delete(message.id);
    message.error ? handler.reject(new Error(message.error)) : handler.resolve(message.result);
  } else if (processReply) {
    const resolve = processReply;
    processReply = null;
    resolve(event.data);
  }
};

const opened = new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = () => reject(new Error(`Could not connect to ${url}`));
});

function rpc(method, params = {}) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`RPC timeout: ${method}`));
    }, 120000);
  });
}

function processPacket(instance, seq, midi, params, frames = 512) {
  const header = params.length ? 28 : 24;
  const buffer = new ArrayBuffer(header + midi.length * 8 + params.length * 20 + frames * 8);
  const view = new DataView(buffer);
  view.setUint8(0, params.length ? 4 : 1);
  view.setUint8(1, 1);
  view.setUint16(2, midi.length, true);
  view.setUint32(4, instance, true);
  view.setUint32(8, seq, true);
  view.setUint32(12, frames, true);
  view.setFloat64(16, seq * frames, true);
  if (params.length) view.setUint16(24, params.length, true);
  let offset = header;
  for (const event of midi) {
    view.setUint32(offset, event.off, true);
    view.setUint8(offset + 4, event.kind);
    view.setUint8(offset + 5, event.pitch);
    view.setUint8(offset + 6, event.vel);
    offset += 8;
  }
  for (const event of params) {
    view.setUint16(offset, event.pluginIndex, true);
    view.setUint32(offset + 4, event.off, true);
    view.setUint32(offset + 8, event.paramId, true);
    view.setFloat64(offset + 12, event.value, true);
    offset += 20;
  }
  return buffer; // planar input is already zero-filled
}

async function processBlock(instance, seq, midi, params) {
  const response = new Promise((resolve, reject) => {
    processReply = resolve;
    setTimeout(() => {
      if (processReply === resolve) { processReply = null; reject(new Error('process timeout')); }
    }, 30000);
  });
  ws.send(processPacket(instance, seq, midi, params));
  return response;
}

await opened;
let instance = null;
try {
  const hello = await rpc('hello');
  if ((hello.protocolVersion ?? 0) < 2) throw new Error('Bridge protocol v2 is required');
  const plugins = await rpc('listPlugins');
  const vital = plugins.find((plugin) => plugin.isInstrument && /vital/i.test(plugin.name));
  const th3 = plugins.find((plugin) => /th3/i.test(plugin.name));
  if (!vital || !th3) {
    console.log('BRIDGE CHAIN SMOKE: SKIPPED (Vital or TH3 is not installed)');
  } else {
    const chain = await rpc('createChain', { pluginIds: [vital.id, th3.id], sampleRate: 48000, maxBlock: 512 });
    instance = chain.instance;
    if (chain.plugins?.length !== 2) throw new Error('Bridge did not create both chain entries');
    const parameters = await rpc('getParameters', { instance, pluginIndex: 0 });
    if (!parameters.length) throw new Error('Vital returned no parameters');
    const states = await rpc('getChainState', { instance });
    if (states.states?.length !== 2 || states.states.some((state) => !state)) throw new Error('Chain state capture failed');
    await rpc('setChainState', { instance, states: [null, null] });
    await rpc('setPluginBypass', { instance, pluginIndex: 1, bypass: true });
    await rpc('setPluginBypass', { instance, pluginIndex: 1, bypass: false });

    let energy = 0;
    for (let seq = 0; seq < 48; seq++) {
      const midi = seq === 0 ? [{ off: 0, kind: 1, pitch: 60, vel: 100 }]
        : seq === 36 ? [{ off: 0, kind: 0, pitch: 60, vel: 0 }] : [];
      const params = seq === 0 ? [{ pluginIndex: 0, off: 127, paramId: parameters[0].id, value: parameters[0].defaultNormalized }] : [];
      const data = await processBlock(instance, seq, midi, params);
      const view = new DataView(data);
      if (view.getUint8(0) !== 2 || view.getUint32(4, true) !== instance) throw new Error('Invalid process response');
      const frames = view.getUint32(12, true);
      const left = new Float32Array(data, 16, frames);
      for (const sample of left) energy += sample * sample;
    }
    if (energy <= 0.001) throw new Error(`Serial chain produced no audio (${energy})`);
    console.log(`BRIDGE CHAIN SMOKE: ALL OK (energy=${energy.toFixed(3)}, parameters=${parameters.length})`);
  }
} finally {
  if (instance !== null) await rpc('destroyInstance', { instance }).catch(() => {});
  ws.close();
}
