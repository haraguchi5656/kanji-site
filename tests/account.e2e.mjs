// ログインと候補の保存の通しの試験（ドット絵バトルの tests/passkey.e2e.mjs と同じやり方）。
// Chromium の仮想の認証器（CDP WebAuthn）で、指紋・顔認証の代わりをさせる。`npm run dev` を動かした状態で:
//   npx playwright install chromium   # 初回だけ
//   npm run test:account              # 既定は http://localhost:8787。別の番地なら node tests/account.e2e.mjs <URL>
//
// 端末 A: ログインせずに候補 → 始める（端末の候補が記録に入る）→ パスキー → 引き継ぎコード
// 端末 B: 自分の候補あり → 引き継ぎコードで続きから（足し合わせ）→ A はログインが切れる
// 端末 A: パスキーで続きから → 2 台で同時に変えても両方残る（409 → 重ねて送り直す）→ ログアウトしても端末の候補は残る
import { chromium } from 'playwright';

const BASE = process.argv[2] || 'http://localhost:8787';
const results = [];
const ok = (name, cond, extra = '') => { results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const wait = ms => new Promise(r => setTimeout(r, ms));

async function device(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true },
  });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('dialog', d => d.accept());
  return { ctx, page, cdp, authenticatorId, errors };
}

// ログインせずに候補を入れた状態で開く
async function openWith(page, marks) {
  await page.goto(BASE);
  await page.evaluate(m => {
    localStorage.setItem('kn2', JSON.stringify({ marks: m, order: Object.keys(m), memo: {}, name: '', f: {} }));
    localStorage.removeItem('kn2sync');
  }, marks);
  await page.reload();
  await page.waitForFunction(() => /字/.test(document.querySelector('#cnt').textContent));
}
const closeAll = page => page.evaluate(() => { while (stack.length) closeTop(); });
const openList = async page => { await closeAll(page); await page.click('#bList'); await page.waitForSelector('#sList.open'); };
const openAcct = async page => { await openList(page); await page.waitForSelector('#lAcct:not([hidden])'); await page.click('#lAcctB'); await page.waitForSelector('#sAcct.open'); };
const synced = page => page.waitForFunction(() => ACC && !pending(), null, { timeout: 15000 });
const local = page => page.evaluate(() => Object.entries(S.marks).map(([c, v]) => c + v).sort().join(' '));
const server = page => page.evaluate(async () => {
  const r = await (await fetch('/api/save')).json();
  return Object.entries(r.data?.marks || {}).map(([c, v]) => c + v).sort().join(' ');
});

const browser = await chromium.launch();
try {
  // ---- 端末 A ----
  const A = await device(browser);
  await openWith(A.page, { '陽': 'k' });
  await openList(A.page);
  await A.page.waitForSelector('#lAcct:not([hidden])');
  ok('A: ログイン前は「この端末にだけ」', (await A.page.textContent('#lAcct')).includes('この端末にだけ'));
  await openAcct(A.page);
  await A.page.fill('#acName', '試験A');
  await A.page.click('#acStart button');
  await A.page.waitForFunction(() => document.querySelector('#acTitle').textContent === '試験A さん');
  await synced(A.page);
  ok('A: 始めると端末の候補が記録に入る', (await server(A.page)) === '陽k', await server(A.page));

  await A.page.click('#acPkNew');
  await A.page.waitForFunction(() => document.querySelector('#acBody').innerText.includes('パスキー 1 個'));
  ok('A: パスキーを作る', true);
  await A.page.click('#acIssue');
  await A.page.waitForFunction(() => /^[A-Z0-9]{5}-[A-Z0-9]{5}$/.test(document.querySelector('#acOut').textContent));
  const code = await A.page.textContent('#acOut');
  ok('A: 引き継ぎコードを出す', true, code);

  // ---- 端末 B: 自分の候補があるところへ引き継ぐ ----
  const B = await device(browser);
  await openWith(B.page, { '海': 'k', '陽': 'h' });
  await openAcct(B.page);
  await B.page.click('#acBody summary');
  await B.page.fill('#acCode', code.toLowerCase());
  await B.page.click('#acRedeem button');
  await B.page.waitForFunction(() => document.querySelector('#acTitle').textContent === '試験A さん');
  await synced(B.page);
  ok('B: 引き継ぐと記録の候補と端末の候補が足される（記録の印を優先）', (await server(B.page)) === '海k 陽k', await server(B.page));
  ok('B: 画面も同じ', (await local(B.page)) === '海k 陽k', await local(B.page));

  await A.page.reload();
  await A.page.waitForFunction(() => /字/.test(document.querySelector('#cnt').textContent));
  await wait(800);
  ok('A: 引き継いだ後はログインが切れる', await A.page.evaluate(() => !ACC && !SY.acc), await A.page.textContent('#toast'));
  ok('A: 端末の候補は残っている', (await local(A.page)) === '陽k');

  // ---- 端末 A: パスキーで戻る ----
  await openAcct(A.page);
  await A.page.click('#acPk');
  await A.page.waitForFunction(() => document.querySelector('#acTitle').textContent === '試験A さん');
  await synced(A.page);
  ok('A: パスキーで続きから（記録の候補が来る）', (await local(A.page)) === '海k 陽k', await local(A.page));
  await closeAll(A.page);

  // ---- 2 台で同時に変える ----
  await A.page.evaluate(() => setMark('空', 'k'));
  await synced(A.page);
  await B.page.evaluate(() => setMark('星', 'h'));  // B はまだ A の変更を知らない（base が古い）→ 409 → 重ねて送り直す
  await synced(B.page);
  ok('A・B: 同時に変えても両方残る', (await server(B.page)) === '星h 海k 空k 陽k', await server(B.page));
  ok('B: 画面にも A の変更が来る', (await local(B.page)) === '星h 海k 空k 陽k', await local(B.page));
  await A.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await A.page.waitForFunction(() => S.marks['星'] === 'h', null, { timeout: 5000 }).catch(() => {});
  ok('A: 画面に戻ると B の変更が来る', (await local(A.page)) === '星h 海k 空k 陽k', await local(A.page));

  // 表示しない・外す・メモ
  await B.page.evaluate(() => { setMark('海', undefined); S.memo['陽'] = '祖父の字'; save(); touch('陽'); });
  await synced(B.page);
  const memo = await B.page.evaluate(async () => (await (await fetch('/api/save')).json()).data.memo['陽']);
  ok('B: 外した字とメモも送られる', (await server(B.page)) === '星h 空k 陽k' && memo === '祖父の字', `${await server(B.page)} / ${memo}`);

  // ---- ログアウト ----
  await openAcct(B.page);
  ok('B: パスキーがあるのでログアウトの説明は「いつでも戻れます」', (await B.page.textContent('#acBody')).includes('パスキーでいつでも戻れます'));
  await B.page.click('#acOutB');
  await B.page.waitForFunction(() => document.querySelector('#acTitle').textContent === 'ログイン');
  ok('B: ログアウトしても端末の候補は残る', (await local(B.page)) === '星h 空k 陽k', await local(B.page));
  const me = await B.page.evaluate(async () => (await fetch('/api/me')).status);
  ok('B: ログアウト後は /api/me が 401', me === 401, String(me));

  // ---- 直接 API ----
  const r = await B.page.evaluate(async () => {
    const bad = await fetch('/api/transfer/redeem', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'AAAAA-AAAAA' }) });
    const big = await fetch('/api/players', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'x'.repeat(21) }) });
    return [bad.status, big.status];
  });
  ok('API: 違う引き継ぎコードは断る', r[0] === 400);
  ok('API: 長すぎる名前は断る', r[1] === 400);

  ok('画面のエラーなし', A.errors.length + B.errors.length === 0, [...A.errors, ...B.errors].join(' / '));
} catch (e) {
  results.push('FAIL 途中で止まった — ' + e.message.split('\n')[0]);
} finally {
  await browser.close();
  console.log(results.join('\n'));
}
