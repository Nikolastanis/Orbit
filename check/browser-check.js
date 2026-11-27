// Orbit browser check: a fake Bluetooth bike sends real FTMS packets; the clock runs fast.
// Usage: node work/orbit/check/browser-check.js work/orbit/index.html <empty scratch folder>
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const page_ = path.resolve(process.argv[2] || 'work/orbit/index.html');
const out = path.resolve(process.argv[3] || '.');
fs.mkdirSync(path.join(out, 'shots'), { recursive: true });

// Runs in the page before its own script.
function fakeBluetooth(mode) {
  class Char extends EventTarget {
    constructor(uuid) { super(); this.uuid = uuid; this.value = null; this.writes = []; }
    async startNotifications() { this.on = true; return this; }
    async writeValue(v) { this.writes.push(Array.from(new Uint8Array(v.buffer || v))); }
    emit(bytes) { if (!this.on) return; this.value = new DataView(new Uint8Array(bytes).buffer); this.dispatchEvent(new Event('characteristicvaluechanged')); }
  }
  const ibd = new Char(0x2ad2), ysN = new Char(0xfff4), ysW = new Char(0xfff1);
  const state = { power: 180, cadence: 88, speed: 30.5, res: 40, stop: false };
  window.__bike = { state, ibd, ysW };
  const services = mode === 'ftms'
    ? { 0x1826: { 0x2ad2: ibd } }
    : { 0xfff0: { 0xfff4: ysN, 0xfff1: ysW } };
  const dev = new EventTarget();
  dev.name = mode === 'ftms' ? 'YS_M1P_1234' : 'YESOUL';
  dev.gatt = {
    connected: false,
    async connect() { this.connected = true; return this; },
    disconnect() { this.connected = false; dev.dispatchEvent(new Event('gattserverdisconnected')); },
    async getPrimaryService(u) {
      const s = services[u]; if (!s) throw new DOMException('No Services matching UUID', 'NotFoundError');
      return { async getCharacteristic(c) { if (!s[c]) throw new DOMException('no char', 'NotFoundError'); return s[c]; } };
    }
  };
  window.__dev = dev;
  navigator.bluetooth = { async requestDevice() { return dev; } };
  setInterval(() => {
    const s = state; const p = s.stop ? 0 : s.power, c = s.stop ? 0 : s.cadence, v = s.stop ? 0 : s.speed;
    if (mode === 'ftms') {
      // flags: speed present (bit0 = 0), cadence (bit2), resistance (bit5), power (bit6), elapsed (bit11)
      const f = 0x0004 | 0x0020 | 0x0040 | 0x0800;
      const b = new DataView(new ArrayBuffer(12));
      b.setUint16(0, f, true); b.setUint16(2, Math.round(v * 100), true); b.setUint16(4, c * 2, true);
      b.setInt16(6, s.res, true); b.setInt16(8, p, true); b.setUint16(10, 0, true);
      ibd.emit(Array.from(new Uint8Array(b.buffer)));
    } else {
      ysN.emit([0, 0, 0, 0, s.res, 0, c, p >> 8, p & 255, 0, 0, 0]);
    }
  }, 500);
}

(async () => {
  const results = [];
  const ok = (name, cond, extra = '') => { results.push(cond); console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
  const browser = await chromium.launch();
  for (const mode of ['ftms', 'yesoul']) {
    const ctx = await browser.newContext({ viewport: { width: 400, height: 860 }, deviceScaleFactor: 1, colorScheme: mode === 'ftms' ? 'dark' : 'light' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error' && !/fonts|ERR_/.test(m.text())) errors.push(m.text()); });
    await page.clock.install();
    await page.addInitScript(fakeBluetooth, mode);
    await page.goto('file://' + page_);
    await page.waitForSelector('#b-start');
    ok(`[${mode}] home renders`, await page.isVisible('#v-home'));
    ok(`[${mode}] eight sessions listed`, (await page.locator('#wo button[data-id]').count()) === 8);

    await page.click('#b-bike');
    await page.clock.runFor(1000);
    const bikeT = await page.textContent('#bike-s');
    ok(`[${mode}] bike connects`, /Connected/.test(bikeT), bikeT);
    if (mode === 'yesoul') {
      const w = await page.evaluate(() => window.__bike.ysW.writes);
      ok('[yesoul] init frame written', JSON.stringify(w) === JSON.stringify([[0xf5, 0x20, 0x20, 0x40, 0xf6]]));
    }
    // choose a session: FTMS run uses Sweet spot, Yesoul run uses free ride
    if (mode === 'ftms') await page.click('#wo button[data-id="sweet"]');
    await page.screenshot({ path: path.join(out, 'shots', `${mode}-home.png`), fullPage: true });
    await page.click('#b-start');
    await page.waitForSelector('#v-ride:not([hidden])', { timeout: 3000 }).catch(() => {});
    ok(`[${mode}] ride view opens`, await page.isVisible('#v-ride'));
    await page.clock.runFor(1500);
    await page.clock.runFor(90 * 1000);
    const pw = await page.textContent('#g-p');
    const cad = await page.textContent('#m-cad');
    ok(`[${mode}] power shown`, pw.trim() === '180', pw);
    ok(`[${mode}] cadence shown`, /^88/.test(cad.trim()), cad);
    if (mode === 'ftms') {
      const spd = await page.textContent('#m-spd'); ok('[ftms] speed shown', /^30\.5/.test(spd.trim()), spd);
      const res = await page.textContent('#m-res'); ok('[ftms] resistance shown', res.trim() === '40', res);
      ok('[ftms] step panel shows warm-up', /Warm up/.test(await page.textContent('#st-lb')));
    } else {
      const spd = await page.textContent('#m-spd'); ok('[yesoul] speed estimated from cadence', /^33\.0/.test(spd.trim()), spd);
    }
    const clock1 = await page.evaluate(() => ride.moving);
    ok(`[${mode}] moving time counts`, clock1 > 85 && clock1 < 95, clock1.toFixed(1));
    await page.screenshot({ path: path.join(out, 'shots', `${mode}-ride.png`), fullPage: true });

    // stop pedalling: auto-pause
    await page.evaluate(() => window.__bike.state.stop = true);
    await page.clock.runFor(20 * 1000);
    const st = await page.textContent('#r-state');
    const clock2 = await page.evaluate(() => ride.moving);
    ok(`[${mode}] auto-pause`, /Paused/.test(st) && clock2 - clock1 < 6, `${st}, +${(clock2 - clock1).toFixed(1)} s`);
    await page.evaluate(() => window.__bike.state.stop = false);
    await page.clock.runFor(5 * 1000);
    ok(`[${mode}] resumes on pedalling`, !/Paused/.test(await page.textContent('#r-state')));

    // checkpoint exists
    ok(`[${mode}] checkpoint written`, await page.evaluate(() => !!localStorage.getItem('orbit.live')));

    // back button must not leave the ride
    await page.goBack().catch(() => {});
    await page.clock.runFor(200);
    ok(`[${mode}] back stays in ride`, await page.isVisible('#v-ride'));

    if (mode === 'ftms') {
      // drop the connection and confirm reconnect
      await page.evaluate(() => window.__dev.gatt.disconnect());
      await page.clock.runFor(200);
      ok('[ftms] lost banner shows', await page.isVisible('#r-lost'));
      await page.clock.runFor(3000);
      ok('[ftms] reconnects', !(await page.isVisible('#r-lost')));
    }

    // end ride (two taps)
    await page.click('#b-end');
    await page.click('#b-end');
    await page.waitForSelector('#v-sum:not([hidden])', { timeout: 5000 }).catch(() => {});
    ok(`[${mode}] summary opens`, await page.isVisible('#v-sum'));
    const big = await page.textContent('#su-big');
    // the second in which pedalling stops or starts honestly averages about half power, so allow a few watts
    const avgP = +(big.replace(/\s+/g, '').match(/Avgpower(\d+)W/) || [])[1];
    ok(`[${mode}] summary avg power near 180`, avgP >= 176 && avgP <= 180, avgP + ' W');
    ok(`[${mode}] checkpoint cleared`, await page.evaluate(() => !localStorage.getItem('orbit.live')));
    const tbl = await page.textContent('#su-tbl');
    const np = +(tbl.match(/Normalized power\s*(\d+) W/) || [])[1];
    ok(`[${mode}] NP near steady power`, np >= 177 && np <= 181, np + ' W');
    await page.screenshot({ path: path.join(out, 'shots', `${mode}-summary.png`), fullPage: true });

    // TCX export
    const dl = page.waitForEvent('download', { timeout: 5000 }).catch(() => null);
    await page.click('#b-tcx');
    const d = await dl;
    if (d) {
      const f = path.join(out, `${mode}.tcx`); await d.saveAs(f);
      const x = fs.readFileSync(f, 'utf8');
      ok(`[${mode}] TCX has trackpoints`, (x.match(/<Trackpoint>/g) || []).length > 80, (x.match(/<Trackpoint>/g) || []).length + ' points');
      ok(`[${mode}] TCX has watts`, /<ns3:Watts>180<\/ns3:Watts>/.test(x));
    } else ok(`[${mode}] TCX download`, false);

    // done → home shows the ride
    await page.click('#b-done');
    await page.clock.runFor(300);
    ok(`[${mode}] back home`, await page.isVisible('#v-home'));
    ok(`[${mode}] ride listed`, (await page.locator('#recent button').count()) === 1);
    ok(`[${mode}] no page errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ramp test with the demo bike: FTP card appears
  {
    const ctx = await browser.newContext({ viewport: { width: 400, height: 860 } });
    const page = await ctx.newPage(); const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.clock.install();
    await page.goto('file://' + page_);
    await page.click('#b-demo');
    await page.click('#wo button[data-id="ramp"]');
    await page.click('#b-start');
    await page.waitForSelector('#v-ride:not([hidden])', { timeout: 3000 }).catch(() => {});
    await page.clock.runFor(9 * 60 * 1000);
    await page.screenshot({ path: path.join(out, 'shots', 'ramp-ride.png') });
    await page.click('#b-end'); await page.click('#b-end');
    await page.waitForSelector('#v-sum:not([hidden])', { timeout: 5000 }).catch(() => {});
    ok('[ramp] FTP result shown', await page.isVisible('#su-ftp'), (await page.textContent('#su-ftp')).replace(/\s+/g, ' ').slice(0, 90));
    await page.click('#su-ftp button');
    ok('[ramp] FTP saved', await page.evaluate(() => SET.ftp !== 150));
    ok('[ramp] no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  // new features with the demo bike: builder, ghost, records, progress
  {
    const ctx = await browser.newContext({ viewport: { width: 400, height: 860 }, colorScheme: 'dark' });
    const page = await ctx.newPage(); const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.clock.install();
    await page.goto('file://' + page_);
    // build a session
    await page.click('.wo-new');
    ok('[build] builder opens', await page.isVisible('#v-build'));
    await page.fill('#bd-name', 'Test blocks');
    await page.click('#bd-set'); await page.fill('#is-n', '2'); await page.fill('#is-wd', '1:00'); await page.fill('#is-rd', '0:30');
    await page.click('#is-add');
    ok('[build] interval set added', (await page.locator('.bstep').count()) === 6, await page.locator('.bstep').count() + ' steps');
    await page.screenshot({ path: path.join(out, 'shots', 'builder.png'), fullPage: true });
    await page.click('#bd-save');
    await page.clock.runFor(300);
    ok('[build] saved and back home', await page.isVisible('#v-home'));
    ok('[build] session listed and selected', /Start Test blocks|Connect bike/.test(await page.textContent('#b-start')) && (await page.locator('#wo button[data-id^="c1"]').count()) === 1);
    // two free rides of 6 minutes on the demo bike; the second races the first
    await page.click('#b-demo');
    await page.click('#wo button[data-id="free"]');
    for (let k = 0; k < 2; k++) {
      await page.click('#b-start');
      await page.waitForSelector('#v-ride:not([hidden])', { timeout: 3000 }).catch(() => {});
      await page.clock.runFor(1000);
      if (k === 1) {
        await page.clock.runFor(30 * 1000);
        ok('[ghost] ghost shown on second ride', await page.isVisible('#r-ghost'), await page.textContent('#r-ghost'));
        await page.screenshot({ path: path.join(out, 'shots', 'bold-ride.png') });
      }
      await page.clock.runFor(6 * 60 * 1000);
      if (k === 1) await page.evaluate(() => { simP += 80; });   // a harder finish: new records
      await page.clock.runFor(30 * 1000);
      await page.click('#b-end'); await page.click('#b-end');
      await page.waitForSelector('#v-sum:not([hidden])', { timeout: 5000 }).catch(() => {});
      if (k === 1) {
        const rec = await page.textContent('#su-rec');
        ok('[ghost] summary reports the ghost', /ghost/.test(rec), rec.replace(/\s+/g, ' ').slice(0, 120));
        await page.screenshot({ path: path.join(out, 'shots', 'summary-2.png'), fullPage: true });
      }
      await page.click('#b-done'); await page.clock.runFor(300);
    }
    ok('[ride] body leaves ride styling', !(await page.evaluate(() => document.body.classList.contains('riding'))));
    // progress ignores demo rides
    console.log('    view before progress:', await page.evaluate(() => view));
    await page.click('#b-prog'); await page.clock.runFor(300);
    await page.waitForSelector('#v-prog:not([hidden])', { timeout: 3000 }).catch(() => {});
    ok('[progress] empty for demo-only history', await page.isVisible('#pg-empty'));
    // mark the rides as real, to see the charts
    await page.evaluate(async () => { for (const r of await DB.rides()) { r.demo = false; delete r.curve; await DB.putRide(r); } });
    await page.click('#b-prog-back'); await page.clock.runFor(300);
    await page.click('#b-prog'); await page.clock.runFor(500);
    await page.waitForFunction(() => document.querySelectorAll('#pg-rec tr').length > 0, null, { timeout: 3000 }).catch(() => {});
    ok('[progress] charts drawn', (await page.locator('#pg-weeks rect').count()) >= 1 && (await page.locator('#pg-curve polyline').count()) >= 1 && (await page.locator('#pg-fit polyline').count()) === 2);
    ok('[progress] records listed', (await page.locator('#pg-rec tr').count()) >= 5, (await page.locator('#pg-rec tr').count()) + ' rows');
    await page.screenshot({ path: path.join(out, 'shots', 'progress.png'), fullPage: true });
    await page.click('#b-prog-back'); await page.clock.runFor(300);
    ok('[progress] back home', await page.isVisible('#v-home'));
    ok('[home] week strip shown', await page.isVisible('#week'), await page.textContent('#week'));
    // edit and delete the custom session
    await page.click('#wo button[data-id^="c1"]'); await page.click('.wo-edit');
    ok('[build] edit opens with steps', (await page.locator('.bstep').count()) === 6);
    await page.click('#bd-del'); await page.click('#bd-del'); await page.clock.runFor(300);
    ok('[build] deleted', (await page.locator('#wo button[data-id^="c1"]').count()) === 0);
    ok('[new] no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  await browser.close();
  const failed = results.filter(r => !r).length;
  console.log(failed ? `\n${failed} FAILED` : '\nall ok');
  process.exit(failed ? 1 : 0);
})();
