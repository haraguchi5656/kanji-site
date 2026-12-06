// 名前の漢字さがし（Cloudflare Workers）。画面は public/ を Cloudflare がそのまま配り、/api/* だけここに来る。
//
// ログインの作りはドット絵バトル（Desktop\cfgames\game-mock の src/index.js）と同じ。直すときは両方を見比べる。
//   違い: 招待コードがない（一般公開）・1 日に始められる数・セーブの大きさと書き込みの食い違いの扱い（base）・
//         引き継ぎコードの代わりに「家族の合言葉」（家族みんなで 1 つの記録を見て変える）。
//
// 使う人は匿名: 名前を付けて始めると、サーバーが端末の鍵（token）を作って Cookie に入れる。
//   - サーバーは鍵そのものを持たず、SHA-256 の値だけを D1 の sessions に置く（漏れても Cookie を作れない）。
//   - 端末ごとに 1 つの session。パスキー・家族の合言葉で入ると、その端末に session が増える（ほかの端末は切れない）。
// 家族の合言葉（family_codes）: 記録ごとに 1 つ。始めた時に作る。入っている人なら誰でも見られ、作り直せる。
//   知っている人は誰でも何度でもその記録に入れる。作り直すと前の合言葉は使えなくなる（入っている端末はそのまま）。
// パスキー: 記録を守りたい人だけが登録する。サーバーは公開鍵だけを持つ（秘密の鍵は端末から出ない）。
// パスワード・メール・外部のログインは使わない。
// ログインしなくてもサイトは使える（候補は端末のブラウザに保存）。ログインすると候補をサーバーにも置く。

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";

const COOKIE = "__Host-kn";          // __Host- … HTTPS 必須・このドメインだけ・パス / 固定（盗み読み・すり替えに強い）
const COOKIE_DAYS = 400;            // ブラウザが許す最長
const NAME_MAX = 20;
const SAVE_MAX_BYTES = 128 * 1024;  // 候補 1 人分の上限（3,000 字すべてに印とメモを付けても収まる大きさ）
const BODY_MAX_BYTES = 160 * 1024;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 文字（0/O・1/I を除く）
const CODE_LEN = 12;                // 32^12 ≒ 10^18 通り。期限がない合言葉でも当て推量では当たらない
const DEVICES_MAX = 100;            // 1 つの記録に入れる端末の数
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const PASSKEYS_MAX = 10;            // 1 人が登録できるパスキーの数
const RP_NAME = "名前の漢字さがし";

// ---- 公開しているための守り ----
// 速さの上限は wrangler.jsonc の ratelimits（数は拠点ごと・おおよそ）。ふつうに使う人が当たらない大きさにしてある。
//   RL_IP     接続元ごと 120 回/分（/api 全部）
//   RL_AUTH   接続元ごと  20 回/分（始める・パスキーで入る・合言葉で入る。鍵を作る所と当て推量される所）
//   RL_PLAYER 使う人ごと  60 回/分（候補の保存などの書き込み。画面は変更をまとめて送る）
// 1 日の上限は D1 で数える（窓が 1 分までの速さの上限では、1 つの接続元から 1 日中作り続けるのを止められないため）。
// 招待コードがない代わりに、全体の上限をゲームより大きくし、接続元ごとの上限で 1 か所からの大量作成を止める。
const STARTS_PER_IP_DAY = 20;        // 同じ接続元から 1 日に始められる数（学校や携帯の回線で大勢が同じ IP でも足りる数）
const STARTS_PER_DAY = 1000;         // 全体で 1 日に始められる数（多数の接続元から記録を作って D1 を埋めるのを止める）
// 「1 日」は日本時間で数える（0 時に戻る）
const AUTH_ROUTES = new Set([
  "POST /api/players",
  "POST /api/family/join",
  "POST /api/passkey/login/options",
  "POST /api/passkey/login/verify",
]);
const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_DEAD_MS = (COOKIE_DAYS + 1) * DAY_MS;  // Cookie は最終利用から 400 日で切れる。それを過ぎた session は誰も使えない

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      // 書き込みは同じサイトの画面からだけ受ける（ほかのサイトに Cookie を使わせない）
      if (request.method !== "GET" && request.headers.get("Origin") !== url.origin) {
        return json({ error: "このサイトの画面からだけ使えます" }, 403);
      }
      const ip = request.headers.get("CF-Connecting-IP") || "local";
      const key = `${request.method} ${url.pathname}`;
      if (!(await allowed(env.RL_IP, ip)) || (AUTH_ROUTES.has(key) && !(await allowed(env.RL_AUTH, ip)))) {
        return tooMany();
      }
      const res = await route({ request, env, url, ip });
      // 使っている間は Cookie の期限を延ばし続ける（currentPlayer が延ばす時と決めた時だけ。ほかで Cookie を出した応答はそちらを優先）
      const renew = renewals.get(request);
      if (renew && res.ok && !res.headers.has("Set-Cookie")) res.headers.set("Set-Cookie", setCookie(renew));
      return res;
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status);
      console.error(e);
      return json({ error: "サーバーで問題が起きました" }, 500);
    }
  },

  // 毎日の掃除（wrangler.jsonc の triggers.crons）
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(cleanup(env, Date.now()));
  },
};

// 期限切れと、もう誰もたどり着けない記録を消す。たどり着ける記録（session・パスキー・家族の合言葉のどれかがある）は消さない。
// 合言葉は、誰も入っていない記録のものでも 400 日は残す（控えておいた人が後で入れる）
async function cleanup(env, now) {
  const today = jstDay(now);
  const results = await env.DB.batch([
    env.DB.prepare("DELETE FROM webauthn_challenges WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM sessions WHERE last_seen < ?").bind(now - SESSION_DEAD_MS),
    env.DB.prepare(
      "DELETE FROM family_codes WHERE COALESCE(last_used, created_at) < ? " +
      "AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.player_id = family_codes.player_id)"
    ).bind(now - SESSION_DEAD_MS),
    env.DB.prepare(
      "DELETE FROM players WHERE created_at < ? " +
      "AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.player_id = players.id) " +
      "AND NOT EXISTS (SELECT 1 FROM passkeys k WHERE k.player_id = players.id) " +
      "AND NOT EXISTS (SELECT 1 FROM family_codes f WHERE f.player_id = players.id)"
    ).bind(now - DAY_MS),
    env.DB.prepare("DELETE FROM ip_starts WHERE day < ?").bind(today),
    env.DB.prepare("DELETE FROM day_salts WHERE day < ?").bind(today),
  ]);
  const n = results.map(r => r.meta.changes);
  console.log(`cleanup: challenges ${n[0]}, sessions ${n[1]}, family codes ${n[2]}, players ${n[3]}, ip_starts ${n[4]}, salts ${n[5]}`);
  return n;
}

async function allowed(limiter, key) {
  const { success } = await limiter.limit({ key });
  return success;
}

function tooMany(message = "混み合っています。少し待ってからもう一度どうぞ") {
  return json({ error: message }, 429, { "Retry-After": "60" });
}

const JST_MS = 9 * 60 * 60 * 1000;

// 日本時間の日付 YYYY-MM-DD
function jstDay(ms) {
  return new Date(ms + JST_MS).toISOString().slice(0, 10);
}

// 日本時間の今日の 0 時（ミリ秒）
function jstDayStart(ms) {
  return Math.floor((ms + JST_MS) / DAY_MS) * DAY_MS - JST_MS;
}

// 同じ接続元から今日始めた数を 1 つ増やし、上限を超えたら断る。IP はその日だけの乱数と混ぜた SHA-256 でだけ置く
async function countStart(env, ip, now) {
  const day = jstDay(now);
  const [, saltRow] = await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO day_salts (day, salt) VALUES (?, ?)").bind(day, randomToken()),
    env.DB.prepare("SELECT salt FROM day_salts WHERE day = ?").bind(day),
  ]);
  const ipHash = await sha256(`${saltRow.results[0].salt}:${ip}`);
  const row = await env.DB.prepare(
    "INSERT INTO ip_starts (day, ip_hash, n) VALUES (?, ?, 1) " +
    "ON CONFLICT(day, ip_hash) DO UPDATE SET n = n + 1 RETURNING n"
  ).bind(day, ipHash).first();
  if (row.n > STARTS_PER_IP_DAY) throw new HttpError(429, "この接続からは、今日はもう新しく始められません");
}

function route(ctx) {
  switch (`${ctx.request.method} ${ctx.url.pathname}`) {
    case "POST /api/players": return createPlayer(ctx);
    case "GET /api/me": return me(ctx);
    case "GET /api/save": return getSave(ctx);
    case "PUT /api/save": return putSave(ctx);
    case "POST /api/family/code": return renewFamilyCode(ctx);
    case "POST /api/family/join": return joinFamily(ctx);
    case "POST /api/logout": return logout(ctx);
    case "POST /api/passkey/register/options": return passkeyRegisterOptions(ctx);
    case "POST /api/passkey/register/verify": return passkeyRegisterVerify(ctx);
    case "POST /api/passkey/login/options": return passkeyLoginOptions(ctx);
    case "POST /api/passkey/login/verify": return passkeyLoginVerify(ctx);
    default: return json({ error: "見つかりません" }, 404);
  }
}

// ---- 使う人・候補の保存 ----

async function createPlayer({ request, env, ip }) {
  const body = await readJson(request);
  const name = cleanName(body.name);
  const id = crypto.randomUUID();
  const now = Date.now();
  await countStart(env, ip, now);
  const { n: today } = await env.DB.prepare("SELECT COUNT(*) AS n FROM players WHERE created_at >= ?")
    .bind(jstDayStart(now)).first();
  if (today >= STARTS_PER_DAY) throw new HttpError(429, "今日は新しく始められる人数がいっぱいです。明日（日本時間 0 時から）どうぞ");
  const { token, statement } = newSession(env, id, now);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO players (id, name, created_at) VALUES (?, ?, ?)").bind(id, name, now),
    env.DB.prepare("INSERT INTO family_codes (code, player_id, created_at) VALUES (?, ?, ?)").bind(randomCode(), id, now),
    await statement,
  ]);
  return json({ id, name }, 201, { "Set-Cookie": setCookie(token) });
}

async function me({ request, env }) {
  const p = await currentPlayer(request, env);
  const [keys, devices, code] = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(*) AS n FROM passkeys WHERE player_id = ?").bind(p.id),
    env.DB.prepare("SELECT COUNT(*) AS n FROM sessions WHERE player_id = ?").bind(p.id),
    env.DB.prepare("SELECT code FROM family_codes WHERE player_id = ?").bind(p.id),
  ]);
  return json({
    id: p.id, name: p.name, created_at: p.created_at,
    passkeys: keys.results[0].n, devices: devices.results[0].n,
    code: code.results[0] ? showCode(code.results[0].code) : null,
  });
}

async function getSave({ request, env }) {
  const p = await currentPlayer(request, env);
  const row = await env.DB.prepare("SELECT data, updated_at FROM saves WHERE player_id = ?").bind(p.id).first();
  return json(row ? { data: JSON.parse(row.data), updated_at: row.updated_at } : { data: null, updated_at: 0 });
}

// 候補を置く。base は画面が最後に受け取った updated_at（まだ何もなければ 0）。
// サーバーの方が新しい（別の端末が先に書いた）ときは書かずに 409 と今の中身を返し、画面が自分の変更を重ねて送り直す。
async function putSave({ request, env }) {
  const p = await currentPlayer(request, env);
  const body = await readJson(request);
  if (body.data === null || typeof body.data !== "object" || Array.isArray(body.data)) throw new HttpError(400, "data がありません");
  const base = Number(body.base) || 0;
  const text = JSON.stringify(body.data);
  if (new TextEncoder().encode(text).length > SAVE_MAX_BYTES) throw new HttpError(413, "候補が多すぎて保存できません");
  const now = Math.max(Date.now(), base + 1);  // 書くたびに必ず増える（同じ時刻に 2 回書いても食い違いを見分けられる）
  const res = base
    ? await env.DB.prepare("UPDATE saves SET data = ?, updated_at = ? WHERE player_id = ? AND updated_at = ?")
      .bind(text, now, p.id, base).run()
    : await env.DB.prepare("INSERT INTO saves (player_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(player_id) DO NOTHING")
      .bind(p.id, text, now).run();
  if (!res.meta.changes) {
    const row = await env.DB.prepare("SELECT data, updated_at FROM saves WHERE player_id = ?").bind(p.id).first();
    throw new HttpError(409, "別の端末で変わっています",
      row ? { data: JSON.parse(row.data), updated_at: row.updated_at } : { data: null, updated_at: 0 });
  }
  return json({ ok: true, updated_at: now });
}

async function logout({ request, env }) {
  const token = readCookie(request, COOKIE);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  return json({ ok: true }, 200, { "Set-Cookie": clearCookie() });
}

// ---- 家族の合言葉 ----

// 合言葉を作り直す（まだ無ければ作る）。前の合言葉はすぐ使えなくなる。入っている端末はそのまま
async function renewFamilyCode({ request, env }) {
  const p = await currentPlayer(request, env);
  const code = randomCode();
  await env.DB.prepare(
    "INSERT INTO family_codes (code, player_id, created_at) VALUES (?, ?, ?) " +
    "ON CONFLICT(player_id) DO UPDATE SET code = excluded.code, created_at = excluded.created_at, last_used = NULL"
  ).bind(code, p.id, Date.now()).run();
  return json({ code: showCode(code) });
}

// 合言葉で記録に入る。この端末に session を足すだけで、ほかの端末は切れない。
// この端末が別の記録に入っていたら、その session は消す（端末に記録は 1 つ）
async function joinFamily({ request, env }) {
  const body = await readJson(request);
  const code = String(body.code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length !== CODE_LEN) throw new HttpError(400, `合言葉は ${CODE_LEN} 文字です`);
  const row = await env.DB.prepare(
    "SELECT p.id, p.name FROM family_codes f JOIN players p ON p.id = f.player_id WHERE f.code = ?"
  ).bind(code).first();
  if (!row) throw new HttpError(400, "合言葉が違います（作り直された後かもしれません）");
  const old = readCookie(request, COOKIE);
  const oldHash = old ? await sha256(old) : null;
  if (oldHash) {
    const s = await env.DB.prepare("SELECT player_id FROM sessions WHERE token_hash = ?").bind(oldHash).first();
    if (s && s.player_id === row.id) return json({ id: row.id, name: row.name, already: true });
  }
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions WHERE player_id = ?").bind(row.id).first();
  if (n >= DEVICES_MAX) throw new HttpError(400, `この記録に入れる端末は ${DEVICES_MAX} 台までです`);
  const now = Date.now();
  const { token, statement } = newSession(env, row.id, now);
  const batch = [
    env.DB.prepare("UPDATE family_codes SET last_used = ? WHERE code = ?").bind(now, code),
    await statement,
  ];
  if (oldHash) batch.unshift(env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(oldHash));
  await env.DB.batch(batch);
  return json({ id: row.id, name: row.name }, 200, { "Set-Cookie": setCookie(token) });
}

const showCode = code => code.replace(/(.{4})(.{4})(.{4})/, "$1-$2-$3");

// ---- パスキー ----
// 問題（challenge）は D1 に置き、id だけを画面に渡す。答え合わせのときに取り出して消す（1 回だけ）。
// rpID はこのサイトのホスト名。ほかのサイトでは同じパスキーは使えない（なりすましのサイトに効かない）。

async function passkeyRegisterOptions({ request, env, url }) {
  const p = await currentPlayer(request, env);
  const existing = await env.DB.prepare("SELECT id, transports FROM passkeys WHERE player_id = ?").bind(p.id).all();
  if (existing.results.length >= PASSKEYS_MAX) throw new HttpError(400, `パスキーは ${PASSKEYS_MAX} 個までです`);
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: url.hostname,
    userName: p.name,
    userDisplayName: p.name,
    userID: new TextEncoder().encode(p.id),
    attestationType: "none",
    excludeCredentials: existing.results.map(r => ({ id: r.id, transports: parseTransports(r.transports) })),
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
  });
  const challengeId = await saveChallenge(env, "register", p.id, options.challenge);
  return json({ challengeId, options });
}

async function passkeyRegisterVerify({ request, env, url }) {
  const p = await currentPlayer(request, env);
  const body = await readJson(request);
  const ch = await takeChallenge(env, body.challengeId, "register");
  if (ch.player_id !== p.id) throw new HttpError(400, "やり直してください");
  let result;
  try {
    result = await verifyRegistrationResponse({
      response: body.response,
      expectedChallenge: ch.challenge,
      expectedOrigin: url.origin,
      expectedRPID: url.hostname,
      requireUserVerification: false,
    });
  } catch (e) {
    console.warn("passkey register verify failed", e?.message);
    throw new HttpError(400, "パスキーを確かめられませんでした");
  }
  if (!result.verified) throw new HttpError(400, "パスキーを確かめられませんでした");
  const c = result.registrationInfo.credential;
  await env.DB.prepare(
    "INSERT INTO passkeys (id, player_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(c.id, p.id, c.publicKey, c.counter, JSON.stringify(c.transports || []), Date.now()).run();
  return json({ ok: true });
}

async function passkeyLoginOptions({ env, url }) {
  // どの人かはまだ分からない（端末に入っているパスキーから選んでもらう）
  const options = await generateAuthenticationOptions({ rpID: url.hostname, userVerification: "preferred" });
  const challengeId = await saveChallenge(env, "login", null, options.challenge);
  return json({ challengeId, options });
}

async function passkeyLoginVerify({ request, env, url }) {
  const body = await readJson(request);
  const ch = await takeChallenge(env, body.challengeId, "login");
  const credId = String(body.response?.id ?? "");
  const pk = await env.DB.prepare("SELECT id, player_id, public_key, counter, transports FROM passkeys WHERE id = ?")
    .bind(credId).first();
  if (!pk) throw new HttpError(400, "このパスキーは登録されていません");
  let result;
  try {
    result = await verifyAuthenticationResponse({
      response: body.response,
      expectedChallenge: ch.challenge,
      expectedOrigin: url.origin,
      expectedRPID: url.hostname,
      credential: {
        id: pk.id,
        publicKey: new Uint8Array(pk.public_key),
        counter: pk.counter,
        transports: parseTransports(pk.transports),
      },
      requireUserVerification: false,
    });
  } catch (e) {
    console.warn("passkey login verify failed", e?.message);
    throw new HttpError(400, "パスキーを確かめられませんでした");
  }
  if (!result.verified) throw new HttpError(400, "パスキーを確かめられませんでした");
  const now = Date.now();
  const { token, statement } = newSession(env, pk.player_id, now);
  await env.DB.batch([
    env.DB.prepare("UPDATE passkeys SET counter = ?, last_used = ? WHERE id = ?")
      .bind(result.authenticationInfo.newCounter, now, pk.id),
    await statement,
  ]);
  const p = await env.DB.prepare("SELECT id, name FROM players WHERE id = ?").bind(pk.player_id).first();
  return json({ id: p.id, name: p.name }, 200, { "Set-Cookie": setCookie(token) });
}

async function saveChallenge(env, kind, playerId, challenge) {
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM webauthn_challenges WHERE expires_at < ?").bind(now),
    env.DB.prepare("INSERT INTO webauthn_challenges (id, kind, player_id, challenge, expires_at) VALUES (?, ?, ?, ?, ?)")
      .bind(id, kind, playerId, challenge, now + CHALLENGE_TTL_MS),
  ]);
  return id;
}

async function takeChallenge(env, id, kind) {
  const row = await env.DB.prepare(
    "DELETE FROM webauthn_challenges WHERE id = ? RETURNING kind, player_id, challenge, expires_at"
  ).bind(String(id ?? "")).first();
  if (!row || row.kind !== kind || row.expires_at < Date.now()) throw new HttpError(400, "時間切れです。もう一度どうぞ");
  return row;
}

function parseTransports(text) {
  try { const v = JSON.parse(text || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}

// ---- 部品 ----

class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

// 新しい session を作る文と、Cookie に入れる合言葉。文は batch に入れて、ほかの書き込みと一緒に通す
function newSession(env, playerId, now) {
  const token = randomToken();
  const statement = sha256(token).then(h =>
    env.DB.prepare("INSERT INTO sessions (token_hash, player_id, created_at, last_seen) VALUES (?, ?, ?, ?)")
      .bind(h, playerId, now, now));
  return { token, statement };
}

async function currentPlayer(request, env) {
  const token = readCookie(request, COOKIE);
  if (!token) throw new HttpError(401, "まだ始めていません");
  const hash = await sha256(token);
  const p = await env.DB.prepare(
    "SELECT p.id, p.name, p.created_at, s.last_seen FROM sessions s JOIN players p ON p.id = s.player_id WHERE s.token_hash = ?"
  ).bind(hash).first();
  if (!p) throw new HttpError(401, "この端末の記録は無効です（ログアウトしたなど）");
  // 書き込みは使う人ごとにも速さを抑える（接続元を変えながら 1 人の記録を叩き続けるのを止める）
  if (request.method !== "GET" && !(await allowed(env.RL_PLAYER, p.id))) {
    throw new HttpError(429, "混み合っています。少し待ってからもう一度どうぞ");
  }
  const now = Date.now();
  if (now - p.last_seen > 60 * 60 * 1000) {  // 最終利用は 1 時間ごとにだけ書く（書き込みの無料枠を使いすぎない）
    await env.DB.prepare("UPDATE sessions SET last_seen = ? WHERE token_hash = ?").bind(now, hash).run();
    renewals.set(request, token);  // 同じ間隔で Cookie も出し直し、期限を今から 400 日に延ばす
  }
  return p;
}

// この応答で Cookie を出し直す合言葉（request ごと。応答を返す所で Set-Cookie に入れる）
const renewals = new WeakMap();

async function readJson(request) {
  if (!(request.headers.get("Content-Type") || "").startsWith("application/json")) {
    throw new HttpError(415, "JSON で送ってください");
  }
  const len = Number(request.headers.get("Content-Length") || 0);
  if (len > BODY_MAX_BYTES) throw new HttpError(413, "大きすぎます");
  const text = await request.text();
  if (text.length > BODY_MAX_BYTES) throw new HttpError(413, "大きすぎます");
  try {
    const v = JSON.parse(text);
    if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error();
    return v;
  } catch {
    throw new HttpError(400, "JSON を読めません");
  }
}

function cleanName(raw) {
  const name = String(raw ?? "").replace(/[\p{C}]/gu, "").trim();
  if (!name) throw new HttpError(400, "名前を入れてください");
  if ([...name].length > NAME_MAX) throw new HttpError(400, `名前は ${NAME_MAX} 文字までです`);
  return name;
}

function randomToken() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomCode() {
  const b = crypto.getRandomValues(new Uint8Array(CODE_LEN));
  return Array.from(b, x => CODE_ALPHABET[x & 31]).join("");
}

async function sha256(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), x => x.toString(16).padStart(2, "0")).join("");
}

function readCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function setCookie(token) {
  return `${COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_DAYS * 86400}`;
}

function clearCookie() {
  return `${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS, ...extra },
  });
}
