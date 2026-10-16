import fs from 'node:fs';
const { chromium, devices } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
// Usage: copy a vault to $DIR/vault (with the fixture note), run the server on :8790 against it, then
//   CHROME=/path/to/chrome node test/e2e.mjs $DIR
const S = process.argv[2], B = process.env.BASE || 'http://127.0.0.1:8790', SH = S + '/shots/';
fs.mkdirSync(SH, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const ctx = await browser.newContext({ ...devices['iPhone 13'], isMobile: false, hasTouch: false, permissions: ['clipboard-read', 'clipboard-write'] });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) process.exitCode = 1; };
const doc = '04 Resources/Book Habits.md';
const sidecar = `${S}/vault/_highlights/04 Resources/Book Habits.json`;

await page.goto(B + '/#/library'); await page.waitForSelector('.tree .folder');
await page.click('[data-folder="04 Resources"] > .row'); await page.waitForTimeout(200);
await page.screenshot({ path: SH + '01-library.png', fullPage: true });
ok(await page.locator('text=Book Habits').count() > 0, 'library lists vault files');

await page.goto(B + '/#/read/' + encodeURIComponent(doc)); await page.waitForSelector('#article h1');
ok(await page.locator('#article table').count() === 1, 'GFM table renders');
ok(await page.locator('#article li.task.done').count() === 1, 'task list renders');
ok(await page.locator('#article .code-head').count() === 1, 'code block header renders');
ok(await page.locator('#article a.wikilink.missing').count() === 1 && await page.locator('#article a.wikilink:not(.missing)').count() === 1, 'wikilinks resolve / flag missing');
ok(await page.locator('#article blockquote.callout').count() === 1 && (await page.textContent('#article blockquote.callout')).includes('render as cards'), 'callout renders with body');
ok(await page.locator('#fm').count() === 1, 'frontmatter card');

// Select a sentence and highlight it via the HUD.
async function select(text) {
  await page.evaluate(t => {
    const art = document.getElementById('article');
    const w = document.createTreeWalker(art, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) {
      const i = n.data.indexOf(t);
      if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + t.length); const s = getSelection(); s.removeAllRanges(); s.addRange(r); r.startContainer.parentElement.scrollIntoView({ block: 'center' }); return; }
    }
    throw new Error('not found: ' + t);
  }, text);
  await page.waitForSelector('#hud:not([hidden])');
}
const Q1 = 'The tool you use to inspect your own memory must leave zero residue.';
await select(Q1);
await page.screenshot({ path: SH + '03-hud.png' });
await page.click('#hud [data-color="yellow"]');
await page.waitForSelector('mark.hl.yellow');
ok((await page.locator('mark.hl.yellow').allTextContents()).join('') === Q1, 'AC-2: highlight painted in doc');
await page.waitForTimeout(400);
let sc = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
ok(sc.highlights.length === 1 && sc.highlights[0].anchor.exact === Q1, 'sidecar JSON written to vault (REQ-18)');

// Second highlight with a note + category.
const Q2 = 'Portable plain-text ensures your ideas outlive the software used to record them.';
await select(Q2);
await page.click('#hud [data-act="hl-note"]');
await page.waitForSelector('#note');
await page.click('#sheet [data-color="green"]'); await page.click('#sheet [data-cat="principle"]');
await page.fill('#note', 'Aligns with local-first ethos.');
await page.click('[data-ins="wikilink"]');
await page.screenshot({ path: SH + '03-annotation.png' });
await page.click('[data-act="hl-save"]'); await page.waitForTimeout(500);
sc = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
const h2 = sc.highlights.find(h => h.anchor.exact === Q2);
ok(h2 && h2.color === 'green' && h2.category === 'principle' && h2.note.startsWith('Aligns') && h2.note.includes('[[]]'), 'note + colour + category saved (REQ-11, REQ-20, REQ-26)');
ok(await page.locator('mark.hl.green.has-note.end').count() === 1, 'note marker in margin');

// Bookmark at "3. Design Decisions".
await page.evaluate(() => window.scrollTo(0, document.getElementById('3-design-decisions').getBoundingClientRect().top + scrollY - document.getElementById('nav').offsetHeight - 4)); await page.waitForTimeout(300);
await page.click('#bm-btn'); await page.fill('#bm-label', 'revisit design decisions'); await page.click('[data-act="bm-save"]');
await page.waitForTimeout(2200);
sc = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
ok(sc.bookmarks.length === 1 && sc.bookmarks[0].headingPath.at(-1) === '3. Design Decisions', 'bookmark anchored to block (REQ-7)');
ok(sc.position && sc.position.scrollPercent > 0.3, 'scroll position persisted (REQ-6)');
await page.screenshot({ path: SH + '02-reader.png' });

// AC-3: edit the source above the highlights, reload — highlights still resolve.
const file = `${S}/vault/${doc}`;
const src = fs.readFileSync(file, 'utf8');
fs.writeFileSync(file, src.replace('## 1. Context', '## 0. Preface\n\nA brand new paragraph inserted above everything, shifting all offsets considerably.\n\n## 1. Context')
  .replace('must leave zero residue', 'should leave zero residue'));
await page.goto(B + '/#/library'); await page.goto(B + '/#/read/' + encodeURIComponent(doc)); await page.waitForSelector('mark.hl.green');
const yellowText = (await page.locator('mark.hl.yellow').allTextContents()).join('');
ok(yellowText.includes('should leave zero residue'), 'AC-3: edited + shifted highlight re-anchors (fuzzy): ' + JSON.stringify(yellowText));
ok((await page.locator('mark.hl.green').allTextContents()).join('') === Q2, 'AC-3: shifted highlight resolves exactly');
// AC-4: reopen resumes at bookmark/position.
const top = await page.evaluate(() => document.getElementById('3-design-decisions').getBoundingClientRect().top);
ok(top > 0 && top < 400, 'AC-4: reopening resumes near saved position (top=' + Math.round(top) + ')');

// Tap a highlight → edit HUD → change colour.
await page.locator('mark.hl.green').first().scrollIntoViewIfNeeded();
await page.evaluate(() => getSelection().removeAllRanges());
await page.locator('mark.hl.green').first().click();
await page.waitForSelector('#hud [data-act="hl-delete"]');
ok(true, 'tap highlight opens edit HUD (REQ-12)');
await page.click('#hud [data-color="blue"]'); await page.waitForSelector('mark.hl.blue');
ok(true, 'colour changed via HUD');

// Highlights list + export.
await page.click('[data-act="doc-highlights"]'); await page.waitForSelector('.hl-card');
ok(await page.locator('.hl-card').count() === 2, 'AC-2: highlights appear in list (REQ-14)');
await page.screenshot({ path: SH + '04-highlights.png', fullPage: true });
await page.click('button[data-act="export"]'); await page.waitForTimeout(600);
const md = fs.readFileSync(`${S}/vault/_highlights/04 Resources/Book Habits.md`, 'utf8');
ok(/> "The tool you use to inspect your own memory should leave zero residue\."\n\n\*Added \d{4}-\d\d-\d\d\*/.test(md), 'AC-5: exported as blockquote + *Added* line');
await page.click('[data-scope="all"]'); await page.waitForSelector('.group-head');
ok(true, 'global list grouped by doc (REQ-15)');
await page.selectOption('[data-filter="color"]', 'yellow'); await page.waitForTimeout(200);
ok(await page.locator('.hl-card').count() === 1, 'colour filter (REQ-16)');

// Dark mode screenshots.
await page.emulateMedia({ colorScheme: 'dark' });
await page.selectOption('[data-filter="color"]', 'all'); await page.click('[data-scope="doc"]'); await page.waitForSelector('.hl-card');
await page.screenshot({ path: SH + '04-highlights-night.png', fullPage: true });
await page.goto(B + '/#/read/' + encodeURIComponent(doc)); await page.waitForSelector('mark.hl');
await page.evaluate(() => window.scrollTo(0, 500)); await page.waitForTimeout(200);
await page.screenshot({ path: SH + '02-reader-night.png' });
await page.goto(B + '/#/settings'); await page.waitForSelector('#typo');
await page.screenshot({ path: SH + '05-settings-night.png', fullPage: true });
await page.emulateMedia({ colorScheme: 'light' });
await page.goto(B + '/#/library'); await page.click('[data-source="local"]'); await page.waitForSelector('.drop');
await page.setInputFiles('#filepick', { name: 'phone-note.md', mimeType: 'text/markdown', buffer: Buffer.from('# Phone note\n\nA local file read on device.') });
await page.waitForSelector('#article h1');
ok((await page.textContent('#article h1')) === 'Phone note', 'local file opens (REQ-1 local)');
await page.goto(B + '/#/library'); await page.click('[data-source="vault"]'); await page.fill('#q', 'residue'); await page.waitForSelector('.search-hit');
ok(true, 'vault search returns results');
await page.fill('#q', ''); await page.waitForTimeout(400);
await page.screenshot({ path: SH + '01-library-resume.png' });

ok(errors.length === 0, 'no page errors ' + JSON.stringify(errors));
await browser.close();
