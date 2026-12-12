'use strict';

// Checks the static page, the inline game logic, and the security headers.
// `node tools/check.js --fix` rewrites the CSP hashes after an HTML edit.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const htmlPath = path.join(root, 'index.html');
const fix = process.argv.indexOf('--fix') !== -1;
const errors = [];

function fail(message) {
  errors.push(message);
}

function assert(cond, message) {
  if (!cond) fail(message);
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('base64');
}

function blocks(html, tag) {
  const re = new RegExp('<' + tag + '\\b([^>]*)>([\\s\\S]*?)</' + tag + '>', 'gi');
  const out = [];
  let match;
  while ((match = re.exec(html))) out.push({ attrs: match[1], body: match[2] });
  return out;
}

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

let html = fs.readFileSync(htmlPath, 'utf8');
const styles = blocks(html, 'style');
const scripts = blocks(html, 'script');
assert(styles.length === 1, 'expected one style block, found ' + styles.length);
assert(scripts.length === 2, 'expected the data block and the game script, found ' + scripts.length);

const styleHashes = styles.map(function (block) { return "'sha256-" + sha256(block.body) + "'"; });
const scriptHashes = scripts.map(function (block) { return "'sha256-" + sha256(block.body) + "'"; });
const csp = [
  "default-src 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "manifest-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "media-src 'none'",
  "style-src 'self' " + styleHashes.join(' '),
  "script-src 'self' " + scriptHashes.join(' ')
].join('; ');

if (fix) {
  const next = html.replace(
    /<meta http-equiv="Content-Security-Policy" content="[^"]*">/,
    '<meta http-equiv="Content-Security-Policy" content="' + csp + '">'
  );
  if (next === html) fail('CSP meta tag was not updated');
  html = next;
  fs.writeFileSync(htmlPath, html);
}

const cspMeta = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/);
assert(cspMeta, 'missing Content-Security-Policy meta tag');
if (cspMeta && cspMeta[1] !== csp) fail('CSP hashes do not match the inline style and scripts');
if (cspMeta && /unsafe-inline|unsafe-eval/.test(cspMeta[1])) fail('CSP allows unsafe inline or eval');
assert(/<meta name="referrer" content="no-referrer">/.test(html), 'missing no-referrer policy');
assert(/property="og:title"/.test(html) && /property="og:description"/.test(html) && /property="og:image"/.test(html), 'Open Graph tags are incomplete');
assert(/rel="icon"/.test(html), 'missing favicon link');

const markup = html
  .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
assert(!/<[^>]+\sstyle\s*=/i.test(markup), 'inline style attributes are not allowed');

const scriptTags = html.match(/<script\b[^>]*>/gi) || [];
scriptTags.forEach(function (tag) {
  const src = /src\s*=\s*["']([^"']+)["']/i.exec(tag);
  if (!src) return;
  if (/^https?:\/\//i.test(src[1]) && !/\sintegrity\s*=/.test(tag)) {
    fail('external script is missing Subresource Integrity: ' + src[1]);
  }
});

const fontFiles = [
  'fonts/fredoka-latin-600-normal.woff2',
  'fonts/fredoka-latin-700-normal.woff2',
  'fonts/fredoka-latin-ext-600-normal.woff2',
  'fonts/fredoka-latin-ext-700-normal.woff2'
];
fontFiles.forEach(function (file) {
  assert(fs.existsSync(path.join(root, file)), 'missing font ' + file);
  assert(html.indexOf(file) !== -1, 'page does not use ' + file);
});
const worker = read('sw.js');
assert(worker.indexOf('sihirli-makine-v5') !== -1, 'service worker cache version was not bumped to v5');
assert(worker.indexOf('startsWith(ON_EK)') !== -1, 'service worker must scope cache cleanup to its own prefix');
fontFiles.forEach(function (file) {
  assert(worker.indexOf(file) !== -1, 'service worker does not cache ' + file);
});

const readme = read('README.md');
assert(readme.indexOf('https://deswear.github.io/sihirli-makine/') !== -1, 'README is missing the play link');
assert(readme.indexOf('docs/ekran.png') !== -1, 'README is missing the screenshot');
const shot = path.join(root, 'docs/ekran.png');
assert(fs.existsSync(shot) && fs.statSync(shot).size > 10000, 'docs/ekran.png is missing');

assert(/id="dil"/.test(html) && /TR<\/span>\s*\|\s*<span[^>]*>EN/.test(html), 'TR | EN language toggle button missing');

const textParts = [html, worker, readme, read('manifest.json'), read('voltcut-gizlilik.html'), read('sitemap.xml'), read('robots.txt')];
const blob = textParts.join('\n');
assert(!/\/home\/|\/Users\/|[A-Za-z]:\\{1,2}[A-Za-z]/.test(blob), 'local filesystem path found');
assert(!/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(blob), 'email address found in project text');
assert(!/AKIA[0-9A-Z]{16}|-----BEGIN |ghp_[A-Za-z0-9]|xox[baprs]-/.test(blob), 'possible secret found');

const game = scripts.filter(function (block) { return !/application\/ld\+json/i.test(block.attrs); })[0];
assert(game, 'game script missing');
if (game) {
  assert(!/\.(?:innerHTML|outerHTML|insertAdjacentHTML)\b|\beval\s*\(|\bnew\s+Function\b/.test(game.body), 'game script must not use innerHTML/outerHTML/eval');
  const context = { console: console };
  context.window = context;
  vm.createContext(context);
  try {
    vm.runInContext(game.body, context, { filename: 'index.html' });
  } catch (error) {
    fail('game script failed: ' + error.message);
  }
  const S = context.SIHIR;
  assert(S, 'SIHIR was not exported');
  if (S) {
    assert(S.LEVELS.length === 20, 'expected 20 levels, found ' + S.LEVELS.length);
    assert(S.PAKETLER.length === 4 && S.PAKETLER[3].id === 'kuantum', 'expected 4 packs ending with kuantum');
    assert(S.machine([1, 2, 3], 1).join('') === '123', 'identity machine failed');
    const add2 = S.LEVELS.filter(function (level) { return level.rule === 'add2'; })[0];
    assert(S.machine([9], add2).join('') === '1', 'add2 should wrap 9 to 1');

    // Quantum Master tier (Levels 17..20)
    assert(S.machine([0, 1, 2, 9], 17).join('') === '9870', 'qmirror (Level 17) failed');
    assert(S.machine([1, 2, 3, 4], 18).join('') === '2357', 'qchain (Level 18) failed');
    assert(S.machine([1, 2, 3, 4], 19).join('') === '5678', 'qspin (Level 19) failed');
    assert(S.machine([2, 5, 1, 8], 20).join('') === '4930', 'qsuper (Level 20) failed');
    assert(S.encodeCustom('qsuper', [2, 5, 1, 8]) === '#m=qsuper~2518', 'quantum custom link encoding failed');
    assert(S.decodeCustom('#m=qsuper~2518').chest.join('') === '2518', 'quantum custom link decoding failed');

    // Quick Solve & Combo Star Badge logic
    assert(S.isQuickSolve(2, 0, 0) === true && S.isQuickSolve(4, 0, 0) === false && S.isQuickSolve(2, 1, 0) === false && S.isQuickSolve(2, 0, 1) === false, 'isQuickSolve thresholds failed');
    assert(S.nextCombo(0, 0) === 1 && S.nextCombo(2, 0) === 3 && S.nextCombo(3, 1) === 0, 'nextCombo streak logic failed');

    // TR / EN i18n checks
    assert(S.I18N && S.I18N.tr && S.I18N.en, 'I18N tr/en dictionary missing');
    const trKeys = Object.keys(S.I18N.tr).sort();
    const enKeys = Object.keys(S.I18N.en).sort();
    assert(JSON.stringify(trKeys) === JSON.stringify(enKeys), 'TR and EN dictionary keys do not match');
    Object.keys(S.RULES).forEach(function (rid) {
      const r = S.RULES[rid];
      assert(r.name && r.enName && r.hint && r.enHint && r.story && r.enStory, 'missing TR/EN fields on rule ' + rid);
      assert(r.name !== r.enName && r.hint !== r.enHint, 'untranslated rule ' + rid);
    });
    S.PAKETLER.forEach(function (p) {
      assert(p.name && p.enName && p.name !== p.enName, 'missing TR/EN pack name on ' + p.id);
    });
    assert(S.detectLang('?lang=en', 'tr') === 'en', 'URL ?lang=en should override stored tr');
    assert(S.detectLang('?foo=1&lang=EN', '') === 'en', 'URL &lang=EN should resolve to en');
    assert(S.detectLang('', 'en') === 'en', 'stored en should resolve to en');
    assert(S.detectLang('?lang=<script>', '') === 'tr', 'invalid lang should fall back to tr');
    assert(S.hintText(17, 'en').indexOf('Subtracts each digit from 9') !== -1, 'English hintText failed');
    assert(S.hintText(17, 'tr').indexOf('Her sayıyı 9') !== -1, 'Turkish hintText failed');
    const enShare = S.shareText({ tur: 'seviye', sira: 17, yildiz: 3, kosu: 2, hatali: 0, hizli: true, kombo: 3, url: 'https://deswear.github.io/sihirli-makine/?lang=en' }, 'en');
    assert(enShare.indexOf('Magic Machine — Level 17 · Quantum Mirror') !== -1 && enShare.indexOf('⚡ Quick Solve · 🔥 Combo x3') !== -1, 'English share card failed');
    const trShare = S.shareText({ tur: 'final', toplam: 60 }, 'tr');
    assert(trShare.indexOf('20 makinenin hepsini çözdüm') !== -1, 'Turkish final share card failed');

    const puzzle = S.newPuzzle(1, function () { return 0; });
    assert(puzzle.chest.join('') === '000', 'seeded puzzle failed');
    assert(S.solve(puzzle, 1, [0, 0, 0]) === true, 'correct chest should open');
    assert(S.solve(puzzle, 1, [1, 0, 0]) === false, 'wrong chest should stay shut');
    assert(S.stars(4) === 3 && S.stars(8) === 2 && S.stars(9) === 1, 'star thresholds changed');
    assert(S.encodeCustom('add2', [1, 2, 3]) === '#m=add2~123', 'custom link encoding changed');
    assert(S.decodeCustom('#m=add2~123').chest.join('') === '123', 'custom link decoding failed');
    assert(S.decodeCustom('#m=<script>~123') === null, 'markup in a link should be rejected');
    assert(S.decodeCustom('#m=constructor~123') === null, 'unknown rule should be rejected');
    assert(S.baglantiOku('#menu') === null, 'ordinary hash is not a machine link');
    assert(S.baglantiOku('#m=same~12').hata === true, 'short machine link should fail gently');
    assert(S.htmlKacis('<img alt="x">') === '&lt;img alt=&quot;x&quot;&gt;', 'html escape missed a tag');
    assert(S.htmlKacis("a'b&c") === 'a&#39;b&amp;c', 'html escape missed a quote or ampersand');
    assert(S.guvenliRenk('#38bdf8') === '#38bdf8', 'safe color was rewritten');
    assert(S.guvenliRenk('red;background:url(x)') === '#6366f1', 'unsafe color was accepted');
    assert(S.kayitTemizle(null).bozuk === false, 'empty save is not corrupt');
    assert(S.kayitTemizle([]).bozuk === true, 'array save should be rejected');
    const bad = S.kayitTemizle({
      yildiz: { '1': 3, '99': 1, __proto__: 1, '2': -3, '3': '<img>' },
      cozuldu: { '1': true, '2': 'yes', '5': false },
      harcanan: -1,
      ses: false,
      gunluk: { son: 'not-a-date', seri: 4, enIyi: 1, bitenTarih: '' }
    });
    assert(bad.bozuk === true, 'corrupt save was accepted');
    assert(bad.durum.yildiz[1] === 3, 'valid stars were dropped');
    assert(bad.durum.yildiz[99] === undefined, 'out-of-range level was kept');
    assert(bad.durum.cozuldu[1] === true && bad.durum.cozuldu[2] === undefined, 'solved flags were not cleaned');
    assert(bad.durum.harcanan === 0 && bad.durum.ses === false, 'settings were not cleaned');
    assert(bad.durum.gunluk.son === '' && bad.durum.gunluk.seri === 0, 'bad streak was kept');
    const healed = S.kayitTemizle(JSON.parse('{"yildiz":{"__proto__":{"polluted":true}},"cozuldu":{}}'));
    assert(healed.durum.yildiz.polluted === undefined && ({}).polluted === undefined, 'prototype key leaked');
    const good = S.kayitTemizle({
      yildiz: { '2': 2, '20': 3 },
      cozuldu: { '1': true, '2': true, '20': true },
      harcanan: 1,
      gunluk: { son: '2026-12-09', seri: 3, enIyi: 4, bitenTarih: '2026-12-09' }
    });
    assert(good.bozuk === false && good.durum.ses === true && good.durum.gunluk.seri === 3 && good.durum.yildiz[20] === 3, 'clean save was rewritten');
    const day = '2026-12-10';
    assert(JSON.stringify(S.dailyPuzzle(day)) === JSON.stringify(S.dailyPuzzle(day)), 'daily puzzle is not stable');
    assert(S.nextStreak('2026-12-09', 4, day) === 5, 'streak should continue from yesterday');
    assert(S.nextStreak(day, 4, day) === 4, 'solving twice in one day should not grow the streak');
    assert(S.nextStreak('2026-12-01', 4, day) === 1, 'a gap should reset the streak');
  }
}

if (errors.length) {
  errors.forEach(function (message) { console.error('FAIL ' + message); });
  process.exit(1);
}
console.log(fix ? 'CSP updated and checks passed' : 'checks passed');
