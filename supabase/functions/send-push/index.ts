// =====================================================================
// 진성검도관 학부모 웹앱 · 웹 푸시 발송 Edge Function
//   - 등·하원 알림(student_id, action) + 성인부 유단자 일괄 공지(mode: "adult_dan", title, body)
//   - 차량 코스 예정 시각 변동 안내(mode: "shuttle_eta", title?, items:[{student_id, body}] 또는 student_id+body)
//   - PIN 자체 검증 → verify_jwt=false 로 배포
//     · 관장님 PIN(instructor_pin_hash): 모든 모드
//     · 차량실장님 PIN(shuttle_pin_hash): 차량 시간 변동 안내(mode: "shuttle_eta")만 허용
//   - Web Push 암호화: RFC 8291 (aes128gcm) + RFC 8188, VAPID: RFC 8292 ES256
//   - 404 / 410 응답은 만료 구독으로 보고 push_subscriptions 에서 자동 삭제
//   - 필요한 프로젝트 시크릿: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT
//   - SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 는 Edge Runtime 이 자동 주입
// =====================================================================

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const VAPID_PUBLIC_KEY = Deno.env.get('VAPID_PUBLIC_KEY') || '';
const VAPID_PRIVATE_KEY = Deno.env.get('VAPID_PRIVATE_KEY') || '';
const VAPID_SUBJECT = Deno.env.get('VAPID_SUBJECT') || 'https://jskumdo.kr';

const enc = new TextEncoder();

function jsonResp(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function b64urlEncode(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(text: string): Uint8Array {
  const pad = '='.repeat((4 - (text.length % 4)) % 4);
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  let hex = '';
  for (let i = 0; i < digest.length; i++) hex += digest[i].toString(16).padStart(2, '0');
  return hex;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: salt as BufferSource, info: info as BufferSource },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

/** RFC 8291 §3.4 / RFC 8188 : 단일 레코드 aes128gcm 암호문(헤더 포함) 생성 */
export async function encryptWebPushPayload(
  payload: Uint8Array,
  p256dhB64: string,
  authB64: string,
): Promise<Uint8Array> {
  const uaPublic = b64urlDecode(p256dhB64);   // 65 byte 비압축 P-256 공개키
  const authSecret = b64urlDecode(authB64);   // 16 byte auth secret
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new Error('invalid p256dh');
  if (authSecret.length !== 16) throw new Error('invalid auth secret');

  const asKeys = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'],
  ) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', asKeys.publicKey)); // 65 byte
  const uaKey = await crypto.subtle.importKey(
    'raw', uaPublic as BufferSource, { name: 'ECDH', namedCurve: 'P-256' }, false, [],
  );
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaKey }, asKeys.privateKey, 256,
  ));

  // IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_public || as_public)
  const keyInfo = concat(enc.encode('WebPush: info\x00'), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\x00'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\x00'), 12);

  const aesKey = await crypto.subtle.importKey('raw', cek as BufferSource, 'AES-GCM', false, ['encrypt']);
  const plaintext = concat(payload, new Uint8Array([0x02])); // 마지막 레코드 구분자 0x02
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce as BufferSource, tagLength: 128 }, aesKey, plaintext as BufferSource,
  ));

  const recordSize = 4096;
  const header = new Uint8Array(16 + 4 + 1 + 65);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, recordSize, false);
  header[20] = 65;
  header.set(asPublic, 21);
  return concat(header, ciphertext);
}

/** RFC 8292 : VAPID JWT(ES256) + Authorization 헤더 값 */
export async function buildVapidAuthorization(endpoint: string): Promise<string> {
  const aud = new URL(endpoint).origin;
  const header = { typ: 'JWT', alg: 'ES256' };
  const payload = {
    aud,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: VAPID_SUBJECT,
  };
  const signingInput = b64urlEncode(enc.encode(JSON.stringify(header))) + '.' +
    b64urlEncode(enc.encode(JSON.stringify(payload)));

  const pub = b64urlDecode(VAPID_PUBLIC_KEY);   // 65 byte 비압축 공개키
  const d = b64urlDecode(VAPID_PRIVATE_KEY);    // 32 byte 개인키 스칼라
  if (pub.length !== 65 || d.length !== 32) throw new Error('invalid VAPID key');
  const jwk = {
    kty: 'EC', crv: 'P-256', ext: true,
    x: b64urlEncode(pub.slice(1, 33)),
    y: b64urlEncode(pub.slice(33, 65)),
    d: b64urlEncode(d),
  };
  const key = await crypto.subtle.importKey(
    'jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(signingInput),
  ));
  const jwt = signingInput + '.' + b64urlEncode(sig);
  return `vapid t=${jwt}, k=${VAPID_PUBLIC_KEY}`;
}

async function restGet(pathAndQuery: string): Promise<any[]> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
  });
  if (!res.ok) throw new Error(`db ${res.status}`);
  return await res.json();
}

async function restDelete(pathAndQuery: string): Promise<void> {
  await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    method: 'DELETE',
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
  });
}

function kstNowHHMM(): string {
  // en-GB → 24시간 HH:MM
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date());
}

interface SubRow { id: number; student_id?: string; endpoint: string; p256dh: string; auth: string }

/** 구독 목록으로 웹 푸시 발송 · 404/410 만료 구독 자동 삭제 */
async function pushToSubscriptions(subs: SubRow[], payloadBytes: Uint8Array) {
  let sent = 0;
  let removed = 0;
  const failed: Array<{ id: number; status?: number; error?: string }> = [];
  for (const sub of subs || []) {
    try {
      const encrypted = await encryptWebPushPayload(payloadBytes, sub.p256dh, sub.auth);
      const authorization = await buildVapidAuthorization(sub.endpoint);
      const res = await fetch(sub.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          'TTL': '86400',
          'Urgency': 'high',
          'Authorization': authorization,
        },
        body: encrypted as BodyInit,
      });
      if (res.status >= 200 && res.status < 300) {
        sent++;
      } else if (res.status === 404 || res.status === 410) {
        await restDelete(`push_subscriptions?id=eq.${sub.id}`);
        removed++;
      } else {
        failed.push({ id: sub.id, status: res.status });
      }
    } catch (e) {
      failed.push({ id: sub.id, error: String((e as Error)?.message || e) });
    }
  }
  return { sent, removed, failed };
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResp(405, { error: 'POST only' });

  let body: any;
  try { body = await req.json(); } catch { return jsonResp(400, { error: 'invalid JSON' }); }

  const pin = String(body.pin ?? '').trim();
  const mode = String(body.mode ?? '').trim();
  const studentId = String(body.student_id ?? '').trim();
  const action = String(body.action ?? '').trim();
  const timeInput = body.time ? String(body.time).trim() : '';
  const adultTitle = String(body.title ?? '').trim().slice(0, 80);
  const adultBody = String(body.body ?? '').trim().slice(0, 300);

  if (!pin) return jsonResp(400, { error: 'pin 이 필요합니다.' });
  if (mode === 'adult_dan') {
    if (!adultTitle || !adultBody) return jsonResp(400, { error: 'title, body 가 필요합니다.' });
  } else if (mode === 'shuttle_eta') {
    const rawItems = Array.isArray(body.items) ? body.items : (studentId ? [{ student_id: studentId, body: body.body }] : []);
    if (!rawItems.length) return jsonResp(400, { error: 'items(student_id, body) 가 필요합니다.' });
    if (rawItems.length > 60) return jsonResp(400, { error: '한 번에 60명까지 발송할 수 있습니다.' });
  } else if (!/^[0-9a-f-]{36}$/i.test(studentId) || (action !== 'in' && action !== 'out')) {
    return jsonResp(400, { error: 'pin, student_id, action(in|out) 이 필요합니다.' });
  }
  if (timeInput && !/^([01]\d|2[0-3]):[0-5]\d$/.test(timeInput)) {
    return jsonResp(400, { error: 'time 형식은 HH:MM 입니다.' });
  }
  if (!SUPABASE_URL || !SERVICE_KEY || !VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
    return jsonResp(500, { error: 'server secrets missing' });
  }

  try {
    // 1) PIN 검증 (sha256 hex)
    //    · 관장님 PIN(instructor_pin_hash) → 모든 모드 허용
    //    · 차량실장님 PIN(shuttle_pin_hash) → 차량 시간 변동 안내(mode === 'shuttle_eta')만 허용
    const settingRows = await restGet(`app_settings?key=in.(instructor_pin_hash,shuttle_pin_hash,director_user_id)&select=key,value`);
    const hashOf = (k: string) => String((settingRows.find((r: any) => r.key === k) || {}).value || '');
    const directorHash = hashOf('instructor_pin_hash');
    const shuttleHash = hashOf('shuttle_pin_hash');
    const got = await sha256Hex(pin);
    let isDirector = !!directorHash && directorHash === got;
    // 관장님 카카오 로그인 직행 모드: 바인딩된 관장님 계정의 유효한 세션 토큰이면 PIN 없이 허용
    //   (verify_jwt=false 이므로 토큰 서명은 Supabase Auth /auth/v1/user 로 직접 확인한다)
    const authHeader = req.headers.get('Authorization') || '';
    const directorUid = hashOf('director_user_id');
    if (!isDirector && directorUid && /^Bearer\s+/i.test(authHeader)) {
      try {
        const ur = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
          headers: { Authorization: authHeader, apikey: SERVICE_KEY },
        });
        if (ur.ok) {
          const u: any = await ur.json();
          if (u && String(u.id) === directorUid) isDirector = true;
        }
      } catch { /* 토큰 확인 실패 → PIN 검증 결과만 사용 */ }
    }
    const isShuttleEta = !!shuttleHash && shuttleHash === got && mode === 'shuttle_eta';
    if (!isDirector && !isShuttleEta) return jsonResp(401, { error: 'PIN이 올바르지 않습니다.' });

    // ── 성인부 유단자 일괄 푸시 (mode: "adult_dan") ──
    if (mode === 'adult_dan') {
      // 활성 관원 중 class_name 에 '성인' 포함 & rank 에 '단' 포함 → 초단·2단·3단·4단...
      const targetStudents = await restGet(
        `students?status=eq.active&class_name=ilike.${encodeURIComponent('*성인*')}&rank=ilike.${encodeURIComponent('*단*')}&select=id,name,rank,class_name`,
      );
      const ids = (targetStudents || []).map((s: any) => String(s.id));
      const subs = ids.length
        ? await restGet(`push_subscriptions?student_id=in.(${ids.join(',')})&select=id,student_id,endpoint,p256dh,auth`) as SubRow[]
        : [];
      const message = {
        title: adultTitle,
        body: adultBody,
        url: '/app.html',
        icon: '/assets/icon-192.png',
        badge: '/assets/icon-192.png',
        tag: 'adult-dan-' + Date.now(),
      };
      const r = await pushToSubscriptions(subs || [], enc.encode(JSON.stringify(message)));
      return jsonResp(200, {
        ok: true, mode: 'adult_dan',
        students: (targetStudents || []).length,
        student_names: (targetStudents || []).map((s: any) => s.name),
        total: (subs || []).length, sent: r.sent, removed: r.removed,
        failed: r.failed.length, failed_items: r.failed,
      });
    }

    // ── 차량 코스 예정 시각 변동 안내 (mode: "shuttle_eta") ──
    //   items: [{ student_id, body }] — 관원별 구독(push_subscriptions) 전부(다중 보호자 포함)에 발송
    if (mode === 'shuttle_eta') {
      const rawItems: any[] = Array.isArray(body.items) ? body.items : [{ student_id: studentId, body: body.body }];
      const etaTitle = (adultTitle || '진성검도관 차량 안내').slice(0, 80);
      const results: Array<Record<string, any>> = [];
      let totalSent = 0, totalRemoved = 0, totalFailed = 0, totalSubs = 0;
      for (const it of rawItems) {
        const sid = String((it && it.student_id) ?? '').trim();
        const msgBody = String((it && it.body) ?? '').trim().slice(0, 300);
        if (!/^[0-9a-f-]{36}$/i.test(sid)) { results.push({ student_id: sid, error: 'bad student_id' }); continue; }
        if (!msgBody) { results.push({ student_id: sid, error: 'body 가 필요합니다.' }); continue; }
        const sRows = await restGet(`students?id=eq.${encodeURIComponent(sid)}&select=id,name&limit=1`);
        if (!sRows.length) { results.push({ student_id: sid, error: '관원을 찾을 수 없습니다.' }); continue; }
        const subs = await restGet(
          `push_subscriptions?student_id=eq.${encodeURIComponent(sid)}&select=id,endpoint,p256dh,auth`,
        ) as SubRow[];
        const message = {
          title: etaTitle,
          body: msgBody,
          url: '/app.html',
          icon: '/assets/icon-192.png',
          badge: '/assets/icon-192.png',
          tag: `shuttle-eta-${sid}`,
        };
        const r = await pushToSubscriptions((subs || []) as SubRow[], enc.encode(JSON.stringify(message)));
        totalSubs += (subs || []).length;
        totalSent += r.sent;
        totalRemoved += r.removed;
        totalFailed += r.failed.length;
        results.push({
          student_id: sid, name: String(sRows[0].name || ''), total: (subs || []).length,
          sent: r.sent, removed: r.removed, failed: r.failed.length,
        });
      }
      return jsonResp(200, {
        ok: true, mode: 'shuttle_eta', title: etaTitle,
        total: totalSubs, sent: totalSent, removed: totalRemoved, failed: totalFailed, results,
      });
    }

    // 2) 관원 이름
    const studentRows = await restGet(
      `students?id=eq.${encodeURIComponent(studentId)}&select=id,name,class_name&limit=1`,
    );
    if (!studentRows.length) return jsonResp(404, { error: '관원을 찾을 수 없습니다.' });
    const studentName = String(studentRows[0].name || '관원');
    const studentIsAdult = String(studentRows[0].class_name || '').includes('성인');

    // 3) 구독 조회
    const subs = await restGet(
      `push_subscriptions?student_id=eq.${encodeURIComponent(studentId)}&select=id,endpoint,p256dh,auth`,
    ) as SubRow[];

    const time = timeInput || kstNowHHMM();
    const title = action === 'in' ? '진성검도관 · 등원 알림' : '진성검도관 · 하원 알림';
    const verb = action === 'in' ? '등원했어요' : '하원했어요';
    const message = {
      title,
      body: `${studentName} ${studentIsAdult ? '관원님이' : '어린이가'} ${time}에 ${verb}`,
      url: '/app.html',
      icon: '/assets/icon-192.png',
      badge: '/assets/icon-192.png',
      tag: `attendance-${studentId}-${action}`,
    };
    const payloadBytes = enc.encode(JSON.stringify(message));
    const r = await pushToSubscriptions((subs || []) as SubRow[], payloadBytes);

    return jsonResp(200, {
      ok: true, student_id: studentId, student_name: studentName, action, time,
      total: (subs || []).length, sent: r.sent, removed: r.removed, failed: r.failed.length, failed_items: r.failed,
    });
  } catch (e) {
    return jsonResp(500, { error: String((e as Error)?.message || e) });
  }
});
