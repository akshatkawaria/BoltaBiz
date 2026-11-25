// Browser walk-through of the full demo (Hindi UI), used for QA before a demo.
//
//   pnpm demo:reset --yes && pnpm demo:start      (in one terminal)
//   npx -y playwright@1 install chromium           (once; optional tool, not a project dependency)
//   node scripts/e2e/demo-flow.cjs                 (in another terminal)
//
// Voice steps call the live Gemini API (4 requests, spaced 15 s apart for free-tier limits).
// If the AI fails on a step, that step is completed through the manual-entry fallback and the
// output says so. Screenshots go to ./e2e-screenshots (or E2E_OUT). Typing text into the
// command box stands in for Wispr Flow; it does not test Wispr Flow itself.
const { chromium } = require('playwright');
const OUT = process.env.E2E_OUT ?? 'e2e-screenshots';
const BASE = process.env.E2E_BASE ?? 'http://localhost:4000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);
(async () => {
  require('fs').mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const errors = [];
  const track = (p) => {
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on(
      'console',
      (m) => m.type() === 'error' && !/401|503|429|502/.test(m.text()) && errors.push(m.text()),
    );
    return p;
  };
  const page = track(
    await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 }),
  );
  const api = (path) => page.evaluate(async (p) => (await fetch('/api/v1' + p)).json(), path);
  const stock = async (item, g) =>
    (await api('/inventory/stock')).data
      .find((r) => r.item.name === item)
      .godowns.find((x) => x.godown.code === g).quantityBase;

  // 1. Login + dashboard + inventory
  await page.goto(BASE);
  await page.getByRole('button', { name: /Suresh Agarwal/ }).click();
  await page.getByRole('heading', { name: /आज का हिसाब/ }).waitFor();
  await page.screenshot({ path: `${OUT}/1-dashboard.png`, fullPage: true });
  await page.goto(`${BASE}/#/stock`);
  await page.getByText('गोदाम-वार स्टॉक').first().waitFor();
  log(
    '1. login, dashboard, inventory OK; Chana G1/G2 =',
    await stock('Chana', 'G1'),
    await stock('Chana', 'G2'),
  );

  const usedAi = {};
  async function speak(label, text, { clarifyGodown, manual } = {}) {
    await page.goto(`${BASE}/#/voice`);
    await page.locator('#command').click();
    await page.keyboard.insertText(text); // Wispr Flow types into the focused field
    await page.keyboard.press('Control+Enter');
    const outcome = await Promise.race([
      page
        .getByRole('heading', { name: /जाँच लें — अभी कुछ/ })
        .waitFor({ timeout: 70000 })
        .then(() => 'preview'),
      page
        .getByRole('heading', { name: 'थोड़ी और जानकारी चाहिए' })
        .waitFor({ timeout: 70000 })
        .then(() => 'clarify'),
      page
        .locator('[role=alert]')
        .waitFor({ timeout: 70000 })
        .then(() => 'error'),
    ]);
    if (outcome === 'clarify') {
      await page.locator('form select').first().selectOption({ label: clarifyGodown });
      await page.getByRole('button', { name: 'आगे बढ़ें' }).click();
      await page.getByRole('heading', { name: /जाँच लें — अभी कुछ/ }).waitFor({ timeout: 30000 });
    }
    if (outcome === 'error') {
      usedAi[label] =
        'fallback: ' + (await page.locator('[role=alert]').innerText()).replace(/\n/g, ' ');
      await page.getByRole('button', { name: 'साफ़ करें' }).click();
      await manual();
    } else usedAi[label] = 'live Gemini' + (outcome === 'clarify' ? ' + clarification' : '');
    await page.screenshot({ path: `${OUT}/${label}-preview.png`, fullPage: true });
    await page.getByRole('button', { name: 'पक्का करें' }).click();
    await page.getByText(/सेव हो गया/).waitFor({ timeout: 30000 });
  }
  // Manual fallback helpers (same preview/confirm path).
  const pick = (labelText, option) =>
    page.getByLabel(labelText, { exact: true }).selectOption({ label: option });
  const fill = (labelText, v) => page.getByLabel(labelText, { exact: true }).fill(v);
  async function manualEntry(type, steps) {
    await page.getByRole('button', { name: type, exact: true }).click();
    await steps();
    await page.getByRole('button', { name: 'दोबारा जाँचें' }).click();
    await page.getByRole('heading', { name: /जाँच लें — अभी कुछ/ }).waitFor({ timeout: 30000 });
  }

  // 2. Voice purchase
  const g2Before = await stock('Chana', 'G2');
  await speak(
    '2-purchase',
    'Godown 2 mein Sharma ji se 50 bori chana aaya, har bori 50 kilo ki hai, rate 4200 rupaye quintal.',
    {
      manual: () =>
        manualEntry('खरीद', async () => {
          await pick('पार्टी', 'Sharma Anaj Bhandar');
          await pick('माल', 'Chana');
          await pick('गोदाम', 'G2 · Station Road Godown');
          await fill('मात्रा', '2500');
          await pick('इकाई', 'kg');
          await fill('रेट', '4200');
          await pick('रेट किस इकाई पर', 'quintal');
        }),
    },
  );
  log(
    '2. purchase:',
    usedAi['2-purchase'],
    '| Chana G2',
    g2Before,
    '→',
    await stock('Chana', 'G2'),
  );
  await sleep(15000);

  // 3. Voice sale with partial payment
  await speak(
    '3-sale',
    'Gupta Traders ko 10 bori chana bheja, total 25000 rupaye, 2000 cash mila.',
    {
      clarifyGodown: 'G1 · Mandi Road Godown',
      manual: () =>
        manualEntry('बिक्री', async () => {
          await pick('पार्टी', 'Gupta Traders');
          await pick('माल', 'Chana');
          await pick('गोदाम', 'G1 · Mandi Road Godown');
          await fill('मात्रा', '10');
          await pick('इकाई', 'bori');
          await fill('रेट', '2500');
          await fill('अभी भुगतान', '2000');
          await pick('भुगतान का तरीका', 'नकद');
        }),
    },
  );
  const gupta = (await api('/parties')).data.find((p) => p.name === 'Gupta Traders');
  log(
    '3. sale:',
    usedAi['3-sale'],
    '| Gupta Traders owes',
    gupta.balance,
    '| Chana G1',
    await stock('Chana', 'G1'),
  );
  await sleep(15000);

  // 4. Transfer
  await speak('4-transfer', 'Godown 1 se 20 bori chana Godown 2 mein transfer karo.', {
    manual: () =>
      manualEntry('गोदाम ट्रांसफर', async () => {
        await pick('माल', 'Chana');
        await pick('किस गोदाम से', 'G1 · Mandi Road Godown');
        await pick('किस गोदाम में', 'G2 · Station Road Godown');
        await fill('मात्रा', '20');
        await pick('इकाई', 'bori');
      }),
  });
  log(
    '4. transfer:',
    usedAi['4-transfer'],
    '| Chana G1/G2',
    await stock('Chana', 'G1'),
    await stock('Chana', 'G2'),
  );
  await sleep(15000);

  // 5. Audit: voice + manual counts (as staff), approval (as owner)
  const staff = track(
    await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 }),
  );
  await staff.goto(BASE);
  await staff.getByRole('button', { name: /Ramu/ }).click();
  await staff.getByRole('heading', { name: /आज का हिसाब/ }).waitFor();
  await staff.goto(`${BASE}/#/audit`);
  await staff.getByLabel('गोदाम चुनें').selectOption({ label: 'G1 · Mandi Road Godown' });
  await staff.getByRole('button', { name: 'नया ऑडिट शुरू करें' }).click();
  await staff.getByText('गिनती जारी').first().waitFor();
  await staff.locator('#audit-command').click();
  await staff.keyboard.insertText('chana 48 bori aur cheeni 34 bori gin liya');
  await staff.keyboard.press('Control+Enter');
  const countOutcome = await Promise.race([
    staff
      .getByRole('button', { name: 'ये गिनती ऑडिट में जोड़ें' })
      .waitFor({ timeout: 70000 })
      .then(() => 'count'),
    staff
      .locator('[role=alert]')
      .waitFor({ timeout: 70000 })
      .then(() => 'error'),
  ]);
  const manualCount = async (item, qty, unit) => {
    await staff.getByLabel('माल', { exact: true }).selectOption({ label: item });
    await staff.getByLabel('मात्रा', { exact: true }).fill(qty);
    await staff.getByLabel('इकाई', { exact: true }).selectOption({ label: unit });
    await staff.getByRole('button', { name: 'गिनती जोड़ें' }).click();
  };
  if (countOutcome === 'count') {
    await staff.getByRole('button', { name: 'ये गिनती ऑडिट में जोड़ें' }).click();
    await staff.getByText(/^2 गिने/).waitFor();
    usedAi['5-audit'] = 'live Gemini voice count';
  } else {
    usedAi['5-audit'] =
      'fallback (manual counts): ' +
      (await staff.locator('[role=alert]').innerText()).replace(/\n/g, ' ');
    await manualCount('Chana', '48', 'bori');
    await staff.getByText(/^1 गिने/).waitFor();
    await manualCount('Cheeni', '34', 'bori');
    await staff.getByText(/^2 गिने/).waitFor();
  }
  await manualCount('Gehun', '50', 'quintal');
  await staff.getByText(/^3 गिने/).waitFor();
  log(
    '5. audit counts:',
    usedAi['5-audit'],
    '| staff approve buttons:',
    await staff.getByRole('button', { name: /मंज़ूर करें/ }).count(),
  );
  await staff.screenshot({ path: `${OUT}/5-audit-counting.png`, fullPage: true });

  await page.goto(staff.url());
  await page.getByText('गिनती जारी').first().waitFor();
  for (const input of await page.getByPlaceholder(/फ़र्क़ का कारण/).all())
    await input.fill('Ginti ke baad sahi kiya');
  await page.getByRole('button', { name: 'मंज़ूर करें और स्टॉक सुधारें' }).click();
  await page.getByText(/सुधार वाउचर नं\./).waitFor();
  await page.screenshot({ path: `${OUT}/6-audit-report.png`, fullPage: true });
  log(
    '6. approved; Chana G1 now',
    await stock('Chana', 'G1'),
    '| Cheeni G1',
    await stock('Cheeni', 'G1'),
  );

  // 7. History, dashboard vs API, English, mobile
  await page.goto(`${BASE}/#/history`);
  await page.getByText('स्टॉक सुधार (ऑडिट)').first().waitFor();
  const hist = (await api('/transactions?limit=5')).data.map((t) => `${t.voucherNo}:${t.type}`);
  log('7. history:', hist.join(', '));
  const d = (await api('/dashboard/summary')).data;
  await page.goto(`${BASE}/#/dashboard`);
  await page.getByRole('heading', { name: /आज का हिसाब/ }).waitFor();
  const shown = await page.locator('main').innerText();
  const fmt = (v) => '₹' + Number(v.split('.')[0]).toLocaleString('en-IN');
  log(
    '   dashboard shows sales',
    fmt(d.sales.total),
    shown.includes(fmt(d.sales.total)),
    '| receivable',
    fmt(d.outstanding.totalReceivable),
    shown.includes(fmt(d.outstanding.totalReceivable)),
  );
  await page.screenshot({ path: `${OUT}/7-dashboard-after.png`, fullPage: true });
  await page.getByRole('button', { name: 'भाषा बदलें' }).click();
  await page.getByRole('heading', { name: /Today's business/ }).waitFor();
  await page.goto(`${BASE}/#/audit`);
  await page.getByText('Stock audit and reconciliation').waitFor();
  log('   English UI OK');
  for (const [w, h, name] of [
    [390, 844, 'phone'],
    [820, 1180, 'tablet'],
  ]) {
    const m = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    await m.context().addCookies(await page.context().cookies());
    let over = [];
    for (const r of ['dashboard', 'voice', 'stock', 'audit', 'history', 'udhaar']) {
      await m.goto(`${BASE}/#/${r}`);
      await m.waitForLoadState('networkidle');
      await sleep(300);
      const o = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (o > 0) over.push(`${r}:${o}px`);
      if (r === 'audit' || r === 'voice') await m.screenshot({ path: `${OUT}/${name}-${r}.png` });
    }
    log(`   ${name} ${w}px horizontal overflow:`, over.length ? over.join(' ') : 'none');
  }
  log('page errors:', errors);
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
