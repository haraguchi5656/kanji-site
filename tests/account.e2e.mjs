// ログインと候補の保存・家族の合言葉の通しの試験（ドット絵バトルの tests/passkey.e2e.mjs と同じやり方）。
// Chromium の仮想の認証器（CDP WebAuthn）で、指紋・顔認証の代わりをさせる。`npm run dev` を動かした状態で:
//   npx playwright install chromium   # 初回だけ
//   npm run test:account              # 既定は http://localhost:8787。別の番地なら node tests/account.e2e.mjs <URL>
//
// 端末 A（始めた人）: ログインせずに候補 → 始める（端末の候補が記録に入る）→ 合言葉 → パスキー
// 端末 B（家族）    : 自分の候補あり → 合言葉の URL から入る（足し合わせ）→ A も入ったまま
// A・B: 同時に変えても両方残る（409 → 重ねて送り直す）→ 画面を出したまま待つと相手の変更が届く
// 端末 C（家族）    : 合言葉を打って入る → 合言葉を作り直すと前の合言葉では入れない（入っている端末はそのまま）
// ログアウトしても端末の候補は残る → パスキーで戻る
import { chromium } from 'playwright';

const BASE = process.argv[2] || 'http://localhost:8787';
const results = [];
const ok = (name, cond, extra = '') => { results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };

async function device(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true },
  });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('dialog', d => d.accept());
  return { ctx, page, errors };
}

// ログインせずに候補を入れた状態で開く
async function openWith(page, marks, hash = '') {
  await page.goto(BASE);
  await page.evaluate(m => {
    localStorage.setItem('kn2', JSON.stringify({ marks: m, order: Object.keys(m), memo: {}, name: '', f: {} }));
    localStorage.removeItem('kn2sync');
  }, marks);
  await page.goto('about:blank');
  await page.goto(BASE + '/' + hash);
  await page.waitForFunction(() => /字/.test(document.querySelector('#cnt').textContent));
}
const closeAll = page => page.evaluate(() => { while (stack.length) closeTop(); });
const openAcct = async page => { await closeAll(page); await page.click('#tabS'); await page.waitForSelector('#pS:not([hidden]) #acct:not([hidden])'); };
const titled = (page, t) => page.waitForFunction(t => document.querySelector('#acTitle').textContent === t, t);
const synced = page => page.waitForFunction(() => ACC && !pending(), null, { timeout: 15000 });
const local = page => page.evaluate(() => Object.entries(S.marks).map(([c, v]) => c + v).sort().join(' '));
const server = page => page.evaluate(async () => {
  const r = await (await fetch('/api/save')).json();
  return Object.entries(r.data?.marks || {}).map(([c, v]) => c + v).sort().join(' ');
});
const loggedIn = page => page.evaluate(async () => (await fetch('/api/me')).status === 200);

const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
try {
  // ---- 端末 A: 始める ----
  const A = await device(browser);
  await openWith(A.page, { '陽': 'k' });
  await A.page.waitForSelector('#sync:not([hidden])');
  ok('A: ログイン前は上に「この端末だけ」', (await A.page.textContent('#sync')).includes('この端末だけ'));
  await openAcct(A.page);
  await A.page.fill('#acName', '試験家');
  await A.page.click('#acStart button');
  await titled(A.page, '試験家 の記録');
  await synced(A.page);
  ok('A: 始めると端末の候補が記録に入る', (await server(A.page)) === '陽k', await server(A.page));
  const code = await A.page.textContent('#acOut');
  ok('A: 上の表示が記録の名前になる', (await A.page.textContent('#sync')).startsWith('試験家 の記録'), await A.page.textContent('#sync'));
  ok('A: 始めた時から合言葉がある', /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code), code);

  await A.page.click('#acPkNew');
  await A.page.waitForFunction(() => document.querySelector('#acBody').innerText.includes('パスキー（1 個）'));
  ok('A: パスキーを作る', true);

  // ---- 端末 B: 合言葉の URL から入る（自分の候補あり）----
  const B = await device(browser);
  await openWith(B.page, { '海': 'k', '陽': 'h' }, '#j=' + code);
  await B.page.waitForSelector('#pS:not([hidden])');
  await titled(B.page, '家族の記録に入る');
  ok('B: URL を開くと「家族の記録に入る」が出る', (await B.page.textContent('#acBody')).includes('2 字は、入る記録に足されます'));
  await B.page.click('#acJoinGo');
  await titled(B.page, '試験家 の記録');
  await synced(B.page);
  ok('B: 入ると記録の候補と端末の候補が足される（記録の印を優先）', (await server(B.page)) === '海k 陽k', await server(B.page));
  ok('B: 画面も同じ', (await local(B.page)) === '海k 陽k', await local(B.page));
  ok('B: URL から合言葉が消える', !(await B.page.evaluate(() => location.hash)));
  ok('A: B が入っても A はログインしたまま', await loggedIn(A.page));
  ok('B: 入っている端末 2 台', (await B.page.textContent('#acBody')).includes('入っている端末 2 台'));

  // ---- 同時に変える・待つと届く ----
  await closeAll(A.page); await closeAll(B.page);
  await A.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));  // A も B の足した字を受け取る
  await A.page.waitForFunction(() => S.marks['海'] === 'k', null, { timeout: 5000 }).catch(() => {});
  await A.page.evaluate(() => setMark('空', 'k'));
  await synced(A.page);
  await B.page.evaluate(() => setMark('星', 'h'));  // B はまだ A の変更を知らない（base が古い）→ 409 → 重ねて送り直す
  await synced(B.page);
  ok('A・B: 同時に変えても両方残る', (await server(B.page)) === '星h 海k 空k 陽k', await server(B.page));
  ok('B: 画面にも A の変更が来る', (await local(B.page)) === '星h 海k 空k 陽k', await local(B.page));
  const t0 = Date.now();
  await A.page.waitForFunction(() => S.marks['星'] === 'h', null, { timeout: 15000 }).catch(() => {});
  ok('A: 画面を出したまま待つと B の変更が届く', (await local(A.page)) === '星h 海k 空k 陽k', `${await local(A.page)}（${Math.round((Date.now() - t0) / 1000)} 秒）`);
  ok('A: 届いた字の枠も変わる', await A.page.evaluate(() => {
    const el = document.querySelector('#grid .cell[data-c="星"]'); return !el || el.dataset.m === 'h';
  }));

  // 外す・メモ
  await B.page.evaluate(() => { setMark('海', undefined); S.memo['陽'] = '祖父の字'; save(); touch('陽'); });
  await synced(B.page);
  const memo = await B.page.evaluate(async () => (await (await fetch('/api/save')).json()).data.memo['陽']);
  ok('B: 外した字とメモも送られる', (await server(B.page)) === '星h 空k 陽k' && memo === '祖父の字', `${await server(B.page)} / ${memo}`);

  // 一括除外も家族で共有する
  await closeAll(A.page);
  await A.page.click('#tabE');
  await A.page.click('[data-cat="d"]');
  await synced(A.page);
  await B.page.evaluate(() => { showTab('c'); document.dispatchEvent(new Event('visibilitychange')); });
  await B.page.waitForFunction(() => S.ex.cats.includes('d'), null, { timeout: 15000 }).catch(() => {});
  await B.page.evaluate(() => { while (stack.length) closeTop(); S.ui.seg = 'all'; S.f.kw = ''; applyFilter(); });
  ok('B: A が決めた一括除外が届き、その字は出ない', await B.page.evaluate(() => S.ex.cats.includes('d') && !VIEW.some(x => x.c === '死') && VIEW.length > 0));
  await A.page.click('[data-cat="d"]');
  await synced(A.page);

  // ---- 端末 C: 合言葉を打って入る → 作り直す ----
  const C = await device(browser);
  await openWith(C.page, {});
  const n0 = await C.page.evaluate(() => { S.ui.seg = 'all'; applyFilter(); return [VIEW.length, VIEW.some(x => x.cat === 'jinmei_variant')]; });
  ok('C: 旧字体などは最初から除外（2,788 字）', n0[0] === 2788 && !n0[1], String(n0));
  await C.page.click('#tabE');
  await C.page.click('#ex_variant');
  const n1 = await C.page.evaluate(() => { showTab('c'); applyFilter(); return VIEW.length; });
  ok('C: 一括除外で旧字体を切ると 3,000 字', n1 === 3000, String(n1));
  await C.page.click('#tabE');
  await C.page.click('#ex_variant');
  await C.page.click('#ex_noname');
  await C.page.click('#ex_unclear');
  const n2 = await C.page.evaluate(() => { showTab('c'); applyFilter(); return [VIEW.length, VIEW.some(x => !x.kun.length && !x.nanori.length), VIEW.some(x => x.meaning_ja_conf === '低'), VIEW.some(x => x.c === '胃')]; });
  ok('C: 名前に向かない字・意味が分かりにくい字を除外できる', n2[0] > 2400 && n2[0] < 2788 && !n2[1] && !n2[2] && !n2[3], String(n2));
  await C.page.click('#tabE');
  await C.page.click('#ex_noname');
  await C.page.click('#ex_unclear');
  await C.page.click('#exSt [data-exs="4"]');
  await C.page.click('#exSt [data-exs="29"]');
  await C.page.click('#exStList summary');
  const st = await C.page.evaluate(() => [document.querySelector('#exStList summary').textContent, document.querySelectorAll('#exStList [data-kc]').length, document.querySelector('#exStList details').open]);
  ok('C: 画数で除外した字を見られる（4画 77字＋29画 1字）', st[0].includes('78字') && st[1] === 78 && st[2], String(st));
  await C.page.click('#exStList [data-kc="鬱"]');
  const r1 = await C.page.evaluate(() => [isEx(BYC.get('鬱')), document.querySelector('#exStList summary').textContent, document.querySelector('#exStList details').open]);
  ok('C: 画数の除外から一つずつ戻せる（一覧は開いたまま）', !r1[0] && r1[1].includes('77字') && r1[2], String(r1));
  await C.page.click('#exSt [data-exs="29"]');
  await C.page.click('#exSt [data-exs="29"]');
  ok('C: 画数を切って入れ直すと、戻した字も除外に戻る', await C.page.evaluate(() => isEx(BYC.get('鬱'))));
  await C.page.click('#ex_noname');
  await C.page.click('[data-kd="k:noname"] summary');
  await C.page.click('[data-kd="k:noname"] [data-kc="胃"]');
  ok('C: 字の種類からも一つずつ戻せる', await C.page.evaluate(() => !isEx(BYC.get('胃')) && isEx(BYC.get('院'))));
  await C.page.click('#ex_noname');
  await C.page.click('#ex_noname');
  ok('C: 字の種類を切って入れ直すと、戻した字も除外に戻る', await C.page.evaluate(() => isEx(BYC.get('胃'))));
  await C.page.click('#ex_noname');
  await C.page.click('[data-cat="d"]');
  await C.page.click('[data-kd="b:d"] summary');
  await C.page.click('[data-kd="b:d"] [data-kc="別"]');
  const r2 = await C.page.evaluate(() => !isEx(BYC.get('別')) && isEx(BYC.get('死')));
  await C.page.click('[data-cat="d"]');
  await C.page.click('[data-cat="d"]');
  ok('C: 縁起の悪い言葉も、戻す → 切って入れ直すと元に戻る', r2 && await C.page.evaluate(() => isEx(BYC.get('別'))));
  await C.page.click('[data-cat="d"]');
  await C.page.click('#exStClear');
  await C.page.click('#tabC');
  await C.page.waitForSelector('#sync:not([hidden])', { timeout: 5000 }).catch(() => {});
  ok('C: 上に「家族で使う」がある', (await C.page.textContent('#sync')).includes('家族で使う'));
  await C.page.click('#sync');
  await C.page.waitForSelector('#pS:not([hidden]) #acct:not([hidden])');
  await C.page.fill('#acCode', code.toLowerCase().replace(/-/g, ' '));
  await C.page.click('#acJoin button');
  await titled(C.page, '試験家 の記録');
  await synced(C.page);
  ok('C: 合言葉を打って入る（小文字・区切りが違っても）', (await local(C.page)) === '星h 空k 陽k', await local(C.page));

  await openAcct(A.page);
  await A.page.click('#acBody details summary');
  await A.page.click('#acRenew');
  await A.page.waitForFunction(old => { const t = document.querySelector('#acOut')?.textContent; return t && t !== old; }, code);
  const code2 = await A.page.textContent('#acOut');
  ok('A: 合言葉を作り直す', code2 !== code, code2);
  const r = await C.page.evaluate(async c => {
    const old = await fetch('/api/family/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: c }) });
    return old.status;
  }, code);
  ok('前の合言葉ではもう入れない', r === 400, String(r));
  ok('作り直しても B・C は入ったまま', (await loggedIn(B.page)) && (await loggedIn(C.page)));
  const again = await C.page.evaluate(async c => (await (await fetch('/api/family/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: c }) })).json()).already, code2);
  ok('入っている記録の合言葉をもう一度使っても端末は増えない', again === true);

  // ---- ログアウト → パスキーで戻る ----
  await openAcct(B.page);
  await B.page.click('#acOutB');
  await titled(B.page, '家族で使う');
  ok('B: ログアウトしても端末の候補は残る', (await local(B.page)) === '星h 空k 陽k', await local(B.page));
  ok('B: ログアウト後は /api/me が 401', !(await loggedIn(B.page)));
  // パスキーは A の端末で作ったので、A でログアウト → パスキーで戻る
  await openAcct(A.page);
  await A.page.click('#acOutB');
  await titled(A.page, '家族で使う');
  await A.page.click('#acPk');
  await titled(A.page, '試験家 の記録');
  await synced(A.page);
  ok('A: パスキーで戻る', (await local(A.page)) === '星h 空k 陽k', await local(A.page));

  // カードの「候補」を押す
  await A.page.evaluate(() => { while (stack.length) closeTop(); S.ui.seg = 'all'; S.ui.view = 'card'; S.f.kw = ''; showTab('c'); applyFilter(); });
  await A.page.click('#grid [data-c="一"] .mk [data-v="k"]');
  ok('A: カードの「候補」で候補に入る', await A.page.evaluate(() => S.marks['一'] === 'k' && document.querySelector('#grid [data-c="一"]').dataset.m === 'k'));

  // 4 列：「除外する」で「除外済み」になり、表には残る。もう一度押すと戻る。更新を押すと表から消える。字を押すと詳細
  await A.page.evaluate(() => { S.ui.view = 'grid'; applyFilter(); });
  const g0 = await A.page.evaluate(() => VIEW.length);
  await A.page.click('#grid [data-c="九"] .xb');
  ok('A: 4 列の「除外する」で「除外済み」になり表に残る', await A.page.evaluate((n) => S.marks['九'] === 'x' && document.querySelector('#grid [data-c="九"] .xb').textContent === '除外済み' && VIEW.length === n && document.querySelector('#bReload').classList.contains('on'), g0));
  await A.page.click('#grid [data-c="九"] .xb');
  ok('A: もう一度押すと除外が外れる', await A.page.evaluate(() => !S.marks['九'] && document.querySelector('#grid [data-c="九"] .xb').textContent === '除外する'));
  await A.page.click('#grid [data-c="十"] .xb');
  await A.page.click('#bReload');
  await A.page.waitForFunction(() => !document.querySelector('#bReload').disabled && !document.querySelector('#grid [data-c="十"]'));
  ok('A: 更新を押すと除外済みの字が表から消える', await A.page.evaluate((n) => S.marks['十'] === 'x' && VIEW.length === n - 1 && !document.querySelector('#bReload').classList.contains('on'), g0));
  ok('A: 4 列の候補に「候補」と書く', await A.page.evaluate(() => document.querySelector('#grid [data-c="一"] .st')?.textContent === '候補'));
  await A.page.evaluate(() => { S.ui.view = 'mini'; applyFilter(); });
  ok('A: 小さい一覧（6 列）', await A.page.evaluate(() => document.querySelector('#grid').className === 'grid mini' && document.querySelector('#grid [data-c="一"]').classList.contains('mc') && getComputedStyle(document.querySelector('#grid')).gridTemplateColumns.split(' ').length === 6));
  await A.page.evaluate(() => { S.ui.view = 'grid'; applyFilter(); });
  await A.page.click('#grid [data-c="九"] .o');
  ok('A: 4 列の字を押すと詳細', await A.page.evaluate(() => document.querySelector('#sDetail').classList.contains('open') && NAV[NI] === '九'));
  await A.page.evaluate(() => { while (stack.length) closeTop(); S.ui.view = 'card'; save(); });

  // Markdown：書き出して、字を動かして貼り付けると反映される。貼り付けに無い字は除外になる
  const md = await A.page.evaluate(() => {
    const t0 = mdExport();
    const u = undecided();
    const keepU = u.slice(2).join(' ');  // 未判定の先頭 2 字を消す → 除外になる
    const t = `## 候補\n- 一：試験のメモ\n- ${u[2]}\n## 迷い中\n## 未判定\n${keepU}\n`;
    const P = mdPlan(t); mdApply(P);
    return [t0.includes('## 候補（') && t0.includes('## 未判定（'), S.marks[u[0]] === 'x' && S.marks[u[1]] === 'x', S.marks[u[2]] === 'k' && S.memo['一'] === '試験のメモ', S.marks['一'] === 'k', !S.marks['星'] || S.marks['星'] === 'x'];
  });
  ok('A: Markdown の書き出しと反映', md.every(Boolean), String(md));
  // 並べ替え：画数の多い順にすると、いちばん画数の多い字が先頭に来る
  await A.page.click('#bSort');
  await A.page.click('#sortList [data-sort="stD"]');
  ok('A: 並べ替えで画数の多い順になる', await A.page.evaluate(() => S.f.sort === 'stD' && VIEW[0].strokes === Math.max(...VIEW.map(x => x.strokes)) && !document.querySelector('#sSort').classList.contains('open')));
  await A.page.evaluate(() => { S.f.sort = 'st'; save(); applyFilter(); });

  // ---- 直接 API ----
  const api = await C.page.evaluate(async () => {
    const post = (p, b) => fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.status);
    return [await post('/api/family/join', { code: 'AAAA-AAAA-AAAA' }), await post('/api/family/join', { code: 'AAAA' }),
      await post('/api/players', { name: 'x'.repeat(21) }), await post('/api/transfer/redeem', { code: 'AAAAA-AAAAA' })];
  });
  ok('API: 違う合言葉は断る', api[0] === 400 && api[1] === 400, api.slice(0, 2).join(','));
  ok('API: 長すぎる名前は断る', api[2] === 400);
  ok('API: 引き継ぎコードはもう無い', api[3] === 404);

  ok('画面のエラーなし', A.errors.length + B.errors.length + C.errors.length === 0, [...A.errors, ...B.errors, ...C.errors].join(' / '));
} catch (e) {
  results.push('FAIL 途中で止まった — ' + e.message.split('\n')[0]);
} finally {
  await browser.close();
  console.log(results.join('\n'));
}
