// Small UI building blocks: knobs, modals, context menus, toasts.

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function btn(label: string, onClick: (e: MouseEvent) => void, cls = ''): HTMLButtonElement {
  const b = el('button', cls, label);
  b.addEventListener('click', onClick);
  return b;
}

export interface KnobOpts {
  label: string; min: number; max: number; value: number;
  fmt?: (v: number) => string; log?: boolean;
  onChange(v: number): void;
}

export function knob(o: KnobOpts): HTMLElement {
  const wrap = el('div', 'knob');
  const cv = document.createElement('canvas');
  cv.width = 56; cv.height = 56;
  const lab = el('div', 'klabel', o.label);
  const val = el('div', 'kval');
  wrap.append(cv, lab, val);
  let v = o.value;
  const fmt = o.fmt ?? ((x: number) => x.toFixed(2));
  const norm = (x: number) => o.log
    ? Math.log(x / o.min) / Math.log(o.max / o.min)
    : (x - o.min) / (o.max - o.min);
  const denorm = (n: number) => o.log
    ? o.min * Math.pow(o.max / o.min, n)
    : o.min + n * (o.max - o.min);
  const draw = () => {
    const c = cv.getContext('2d')!;
    c.clearRect(0, 0, 56, 56);
    const cx = 28, cy = 28, r = 22;
    const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
    c.lineWidth = 5; c.lineCap = 'round';
    c.strokeStyle = '#0a0b0e';
    c.beginPath(); c.arc(cx, cy, r, a0, a1); c.stroke();
    const a = a0 + (a1 - a0) * Math.max(0, Math.min(1, norm(v)));
    c.strokeStyle = '#4f9cf0';
    c.beginPath(); c.arc(cx, cy, r, a0, a); c.stroke();
    c.strokeStyle = '#c8cdd8'; c.lineWidth = 3;
    c.beginPath(); c.moveTo(cx + Math.cos(a) * 8, cy + Math.sin(a) * 8);
    c.lineTo(cx + Math.cos(a) * 17, cy + Math.sin(a) * 17); c.stroke();
    val.textContent = fmt(v);
  };
  draw();
  let dragging = false, startY = 0, startN = 0;
  cv.addEventListener('pointerdown', (e) => {
    dragging = true; startY = e.clientY; startN = norm(v);
    cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dn = (startY - e.clientY) / 150;
    v = denorm(Math.max(0, Math.min(1, startN + dn)));
    draw(); o.onChange(v);
  });
  cv.addEventListener('pointerup', () => { dragging = false; });
  cv.addEventListener('dblclick', () => { v = o.value; draw(); o.onChange(v); });
  return wrap;
}

export function modal(title: string, build: (body: HTMLElement, close: () => void) => void): void {
  const ov = el('div', 'modal-overlay');
  const m = el('div', 'modal');
  const t = el('div', 'modal-title');
  t.append(el('span', '', title));
  const x = btn('✕', () => close());
  t.append(x);
  const body = el('div', 'modal-body');
  m.append(t, body);
  ov.append(m);
  const close = () => ov.remove();
  ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
  document.body.append(ov);
  build(body, close);
}

export function contextMenu(x: number, y: number, items: (readonly [string, () => void] | 'sep')[]): void {
  document.querySelectorAll('.ctx-menu').forEach(m => m.remove());
  const menu = el('div', 'ctx-menu');
  for (const it of items) {
    if (it === 'sep') { menu.append(el('hr')); continue; }
    const d = el('div', '', it[0]);
    d.addEventListener('click', () => { menu.remove(); it[1](); });
    menu.append(d);
  }
  menu.style.left = x + 'px'; menu.style.top = y + 'px';
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  if (r.right > innerWidth) menu.style.left = (x - r.width) + 'px';
  if (r.bottom > innerHeight) menu.style.top = (y - r.height) + 'px';
  const off = (e: MouseEvent) => { if (!menu.contains(e.target as Node)) { menu.remove(); removeEventListener('mousedown', off); } };
  setTimeout(() => addEventListener('mousedown', off), 0);
}

export function toast(msg: string, isErr = false): void {
  let wrap = document.querySelector('.toast-wrap') as HTMLElement | null;
  if (!wrap) { wrap = el('div', 'toast-wrap'); document.body.append(wrap); }
  const t = el('div', 'toast' + (isErr ? ' err' : ''), msg);
  wrap.append(t);
  setTimeout(() => t.remove(), isErr ? 6000 : 3500);
}

export function download(name: string, data: ArrayBuffer | Blob, mime = 'application/octet-stream'): void {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export function pickFile(accept: string, cb: (f: File) => void): void {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = accept;
  inp.onchange = () => { if (inp.files?.[0]) cb(inp.files[0]); };
  inp.click();
}

export function fmtDb(lin: number): string {
  if (lin <= 0.0001) return '-inf';
  return (20 * Math.log10(lin)).toFixed(1) + 'dB';
}

export function fmtHz(v: number): string {
  return v >= 1000 ? (v / 1000).toFixed(1) + 'k' : Math.round(v) + '';
}

export function fmtMs(v: number): string {
  return v >= 1 ? v.toFixed(2) + 's' : Math.round(v * 1000) + 'ms';
}
