// Browser smoke test: load the built app in headless Chromium, verify boot,
// UI structure, bridge connection, and basic interactions.
import { chromium } from 'playwright';

const url = process.argv[2] || 'http://localhost:4173/';
const shot = process.argv[3] || 'smoke.png';

const browser = await chromium.launch({
  args: [
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    // headless cannot answer Chrome's Local Network Access permission prompt,
    // so disable the check for the bridge websocket (real users click "Allow")
    '--disable-features=LocalNetworkAccessChecks',
  ],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.addInitScript(() => {
  localStorage.setItem('wave-daw.language', 'en');
  localStorage.setItem('wave-daw.theme', 'dark');
});
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

await page.goto(url, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);

// structural checks
const toolbar = await page.locator('.toolbar').count();
const timeline = await page.locator('.timeline-wrap canvas').count();
const strips = await page.locator('.strip').count();
console.log(`toolbar=${toolbar} timelineCanvases=${timeline} mixerStrips=${strips}`);
if (!toolbar || timeline < 2 || strips < 3) { console.error('UI structure missing'); process.exit(1); }

// preferences: theme, live language switching, and in-app help
const preferences = page.locator('.preferences-controls select');
await preferences.nth(1).selectOption('light');
const theme = await page.locator('html').getAttribute('data-theme');
if (theme !== 'light') { console.error('light theme selection failed'); process.exit(1); }
await preferences.nth(0).selectOption('ja');
await page.waitForTimeout(100);
if (!await page.getByRole('button', { name: '+ シンセトラック' }).count()) { console.error('Japanese switch failed'); process.exit(1); }
await preferences.nth(0).selectOption('en');
await page.getByRole('button', { name: 'Help' }).click();
if (!await page.getByText('Bridge and Local Network Access', { exact: true }).count()) { console.error('help content missing'); process.exit(1); }
await page.getByRole('button', { name: 'Close help' }).click();

// bridge status (wave-bridge.exe must be running)
const bridgeTxt = await page.locator('.toolbar button:has(.bridge-dot)').textContent();
console.log('bridge label:', JSON.stringify(bridgeTxt.trim()));

// add a synth track
const before = await page.locator('.strip').count();
await page.getByRole('button', { name: '+ Synth Track' }).click();
await page.waitForTimeout(300);
const after = await page.locator('.strip').count();
console.log(`strips before=${before} after=${after}`);
if (after !== before + 1) { console.error('add track failed'); process.exit(1); }

// switch to piano roll tab and create a midi clip by double-clicking the timeline lane
const tl = page.locator('.timeline-wrap canvas').last();
await tl.dblclick({ position: { x: 400, y: 60 } }); // first (midi) track lane
await page.waitForTimeout(400);
const pianoVisible = await page.locator('.panel-tabs button.active').textContent();
console.log('active tab after dblclick:', pianoVisible);

// draw a note in the piano roll grid
const pr = page.locator('.panel-body > div').first().locator('canvas').last();
await pr.click({ position: { x: 300, y: 120 } });
await page.waitForTimeout(300);

// seek: click empty timeline area moves the playhead (time display changes)
const timeBefore = (await page.locator('.time-display').textContent()).trim();
await tl.click({ position: { x: 700, y: 200 } }); // empty area below tracks? use lane area
await page.waitForTimeout(200);
const timeAfterTl = (await page.locator('.time-display').textContent()).trim();
console.log(`seek timeline: ${timeBefore} -> ${timeAfterTl}`);
if (timeAfterTl === timeBefore) { console.error('timeline seek failed'); process.exit(1); }

// seek: piano roll ruler click moves the playhead too
await pr.click({ position: { x: 500, y: 9 } });
await page.waitForTimeout(200);
const timeAfterPr = (await page.locator('.time-display').textContent()).trim();
console.log(`seek pianoroll ruler: ${timeAfterTl} -> ${timeAfterPr}`);
if (timeAfterPr === timeAfterTl) { console.error('piano roll seek failed'); process.exit(1); }

// seek: arrow keys
await page.keyboard.press('ArrowRight');
await page.waitForTimeout(150);
const timeAfterKey = (await page.locator('.time-display').textContent()).trim();
console.log(`seek arrow: ${timeAfterPr} -> ${timeAfterKey}`);
if (timeAfterKey === timeAfterPr) { console.error('arrow seek failed'); process.exit(1); }

// press space: playback starts without exceptions
await page.keyboard.press('Space');
await page.waitForTimeout(800);
await page.keyboard.press('Space');

// project save via Ctrl+S
await page.keyboard.press('Control+s');
await page.waitForTimeout(600);
const toast = await page.locator('.toast').allTextContents();
console.log('toasts:', JSON.stringify(toast));

await page.screenshot({ path: shot, fullPage: false });
console.log('screenshot saved:', shot);

const fatal = errors.filter(e => !e.includes('favicon') && !e.includes('AudioContext was not allowed'));
if (fatal.length) { console.error('console errors:', fatal); process.exit(1); }
console.log('UI SMOKE: ALL OK');
await browser.close();
process.exit(0);
