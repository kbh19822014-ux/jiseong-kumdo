// =====================================================================
// 진성검도관 학부모 웹앱 · 주소/장소 → 좌표 지오코딩 Edge Function
//   1순위: Kakao Local (키워드/주소 검색)  [KAKAO_REST_KEY 시크릿]
//          - "일곡위파크 정문 앞" 처럼 뒤에 붙은 수식어를 줄여가며 후보 질의
//          - hint(권역/동 이름)가 주소·장소명에 맞는 결과를 우선 선택
//   2순위: OpenStreetMap Nominatim (무료 fallback)
//   응답: { ok, lat, lng, label, address, source: 'kakao' | 'osm' } | { ok: false }
//   verify_jwt=false 로 배포 (anon 키로 호출)
// =====================================================================

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const KAKAO_REST_KEY = Deno.env.get('KAKAO_REST_KEY') || '';
// 광주광역시 권역 밖 좌표는 잘못 찾은 것으로 본다 (Nominatim 오매칭 방지)
const GJU = { minLat: 35.05, maxLat: 35.30, minLng: 126.75, maxLng: 127.10 };

function jsonResp(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function inGwangju(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng)
    && lat >= GJU.minLat && lat <= GJU.maxLat && lng >= GJU.minLng && lng <= GJU.maxLng;
}

function withTimeout(p: Promise<Response>, ms: number): Promise<Response> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((r) => { clearTimeout(t); resolve(r); }).catch((e) => { clearTimeout(t); reject(e); });
  });
}

interface GeoHit { lat: number; lng: number; label: string; address: string; source: string; score?: number }

function buildCandidates(query: string, hint: string): string[] {
  const out: string[] = [];
  const add = (s: string) => {
    const v = s.replace(/\s+/g, ' ').trim();
    if (v.length >= 2 && out.indexOf(v) < 0) out.push(v);
  };
  const suffixRe = /(정문|후문|측문|정류장|앞|건너편|맞은편|입구|사거리|부근|근처|쪽|방면)\s*$/;
  add(query);
  let cleaned = query.replace(suffixRe, '').trim();
  for (let i = 0; i < 3 && cleaned && cleaned !== query; i++) {
    add(cleaned);
    cleaned = cleaned.replace(suffixRe, '').trim();
  }
  // 뒤 토큰을 하나씩 떼어 본다: "일곡위파크 정문 앞" → "일곡위파크 정문" → "일곡위파크"
  const toks = query.split(' ');
  for (let n = toks.length - 1; n >= 1; n--) add(toks.slice(0, n).join(' '));
  if (hint) add(hint);
  return out.slice(0, 6);
}

async function kakaoSearch(query: string, hintTokens: string[]): Promise<GeoHit | null> {
  if (!KAKAO_REST_KEY) return null;
  const h = { Authorization: 'KakaoAK ' + KAKAO_REST_KEY };
  const docs: Array<{ lat: number; lng: number; label: string; address: string; score: number }> = [];
  try {
    const r = await withTimeout(fetch(
      'https://dapi.kakao.com/v2/local/search/keyword.json?size=5&query=' + encodeURIComponent(query),
      { headers: h },
    ), 6000);
    if (r.ok) {
      const j = await r.json();
      for (const d of (j.documents || [])) {
        const lat = Number(d.y), lng = Number(d.x);
        if (!inGwangju(lat, lng)) continue;
        const label = String(d.place_name || query);
        const address = String(d.road_address_name || d.address_name || '');
        const text = label + ' ' + address + ' ' + String(d.address_name || '');
        let score = 1;
        for (const t of hintTokens) if (t && text.indexOf(t) >= 0) score += 5;
        if (label.indexOf(query) >= 0) score += 2;
        docs.push({ lat, lng, label, address, score });
      }
    }
  } catch (_e) { /* fall through */ }
  if (!docs.length) {
    try {
      const r = await withTimeout(fetch(
        'https://dapi.kakao.com/v2/local/search/address.json?size=5&query=' + encodeURIComponent(query),
        { headers: h },
      ), 6000);
      if (r.ok) {
        const j = await r.json();
        for (const d of (j.documents || [])) {
          const lat = Number(d.y), lng = Number(d.x);
          if (!inGwangju(lat, lng)) continue;
          const label = String(d.address_name || query);
          const address = String(d.road_address_name || d.address_name || '');
          let score = 1;
          for (const t of hintTokens) if (t && (label + ' ' + address).indexOf(t) >= 0) score += 5;
          docs.push({ lat, lng, label, address, score });
        }
      }
    } catch (_e) { /* fall through */ }
  }
  if (!docs.length) return null;
  docs.sort((a, b) => b.score - a.score);
  const best = docs[0];
  return { lat: best.lat, lng: best.lng, label: best.label, address: best.address, source: 'kakao', score: best.score };
}

async function kakaoLocal(query: string, hint: string): Promise<GeoHit | null> {
  const hintClean = hint.replace(/(동|읍|면)$/, '').trim();
  const hintTokens = [hint, hintClean].filter((x) => x && x.length >= 1);
  const cands = buildCandidates(query, '');
  let fallback: GeoHit | null = null;
  for (const c of cands) {
    const hit = await kakaoSearch(c, hintTokens);
    if (!hit) continue;
    if ((hit.score || 0) >= 6) return { lat: hit.lat, lng: hit.lng, label: hit.label, address: hit.address, source: hit.source }; // 권역 힌트와 맞으면 바로 채택
    if (!fallback) fallback = hit;
  }
  return fallback ? { lat: fallback.lat, lng: fallback.lng, label: fallback.label, address: fallback.address, source: fallback.source } : null;
}

async function nominatim(query: string, hint: string): Promise<GeoHit | null> {
  const cands = buildCandidates(query, '');
  for (const c of cands.slice(0, 4)) {
    const q = /광주/.test(c) ? c : ('광주광역시 ' + (hint ? hint + ' ' : '') + c);
    try {
      const r = await withTimeout(fetch(
        'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=3&countrycodes=kr&accept-language=ko&q=' + encodeURIComponent(q),
        { headers: { 'User-Agent': 'jskumdo.kr-geocode/1.0 (jinseong kendo)', 'Accept-Language': 'ko' } },
      ), 8000);
      if (!r.ok) continue;
      const arr = await r.json();
      if (Array.isArray(arr)) {
        for (const x of arr) {
          const lat = Number(x.lat), lng = Number(x.lon);
          if (inGwangju(lat, lng)) {
            return { lat, lng, label: x.name || String(x.display_name || '').split(',')[0] || query, address: String(x.display_name || ''), source: 'osm' };
          }
        }
      }
    } catch (_e) { /* next */ }
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResp(405, { ok: false, error: 'method_not_allowed' });
  let body: { query?: string; hint?: string } = {};
  try { body = await req.json(); } catch (_e) { return jsonResp(400, { ok: false, error: 'bad_json' }); }
  const query = String(body.query || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const hint = String(body.hint || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (query.length < 2) return jsonResp(400, { ok: false, error: 'query_too_short' });

  const k = await kakaoLocal(query, hint);
  if (k) return jsonResp(200, { ok: true, ...k });
  const n = await nominatim(query, hint);
  if (n) return jsonResp(200, { ok: true, ...n });
  return jsonResp(200, { ok: false });
});
