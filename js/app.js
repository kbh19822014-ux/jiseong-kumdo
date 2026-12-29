/* =========================================================
   진성검도관 학부모 웹앱 (등·하원 · 일정 · 수련앨범 · 공지 · 미션·장비 · 관장님 모드)
   Supabase 실서버 연동: 로그인 전에는 체험 모드, 카카오 로그인 후 실데이터
   ========================================================= */
(function () {
  'use strict';

  /* =============== Supabase (공개 URL + anon/publishable 키만) =============== */
  var SB_CFG = window.JINSEONG_SUPABASE || {};
  var sb = (window.supabase && window.supabase.createClient && SB_CFG.url && SB_CFG.anonKey && SB_CFG.anonKey.indexOf('__') !== 0)
    ? window.supabase.createClient(SB_CFG.url, SB_CFG.anonKey)
    : null;
  var LIVE = { notices: false, album: false };
  var authSession = null;
  var myChildren = [];       // 로그인한 학부모와 연결된 students 행
  var realMode = false;      // true → state/KIDS 가 DB 자녀 데이터로 채워짐
  var dbAttendance = {};     // kidId → { 'YYYY-MM-DD': { status, inTime, outTime } }
  var myApplications = {};   // 'scheduleId:studentId' → 일정 참가 신청 행
  var realtimeChannel = null;
  var ADMIN = { unlocked: false, pin: '', role: '', sessionBound: false, directorBound: null, name: '', roster: [], inquiries: [], schedApps: [], statsMonth: '', stats: null, joinReqs: { pending: [], recent: [] }, joinSig: '' };
  var DIRECTOR_NAME = '이진성';
  var DIRECTOR_SESSION_PIN = '__kakao_director__'; // 이진성 관장님 카카오 세션 모드 — 서버 _pin_ok 이 auth.uid() 로 판정

  /* =============== 신규 관원 등록 신청 (join_requests) =============== */
  var JOIN = { loaded: false, items: [], open: false };
  var joinPollTimer = null;

  /* =============== 초등부 차량 탑승 체크 · 실시간 차량 위치 =============== */
  var SHUTTLE_ROUTES = ['매곡동', '예술고 앞 힐스테이트', '용봉동', '일곡동', '기타'];
  var SHUTTLE_ROUTE_COORDS = {
    '매곡동': [35.1970, 126.8900],
    '예술고 앞 힐스테이트': [35.1952, 126.8848],
    '용봉동': [35.1845, 126.9012],
    '일곡동': [35.2032, 126.8985]
  };
  var SHUTTLE_CLASS_TIMES = [
    { value: '16:00 – 17:00', label: '16:00 - 17:00 (1부)' },
    { value: '17:00 – 18:00', label: '17:00 - 18:00 (2부)' },
    { value: '18:00 – 19:00', label: '18:00 - 19:00 (3부)' },
    { value: '19:30 – 21:00', label: '19:30 - 21:00 (4부)' }
  ];
  // 도장 도착 목표 프리셋 — “도착은 항상 수업 10분 전” (수업 시작 - 10분)
  var SHUTTLE_ARRIVE_SLOTS = [
    { value: '1', label: '1부 16:00', arrive: '15:50', start: '16:00', end: '17:00' },
    { value: '2', label: '2부 17:00', arrive: '16:50', start: '17:00', end: '18:00' },
    { value: '3', label: '3부 18:00', arrive: '17:50', start: '18:00', end: '19:00' },
    { value: '4', label: '4부 19:30', arrive: '19:20', start: '19:30', end: '21:00' }
  ];
  var SHUTTLE_DIR_LABELS = { in: '등원', out: '하원' };
  var SHUTTLE_ETA_DWELL_MIN = 2;     // 정류장 정차 여유(분)
  var SHUTTLE_SAME_STOP_M = 50;     // 합승 정류장 판별: 두 관원 좌표 직선 50m 이내(또는 공백 제거한 장소명 동일)
  var SHUTTLE_FALLBACK_KMH = 25;    // OSRM 실패 시 거리 기반 추정 속도
  var SHUTTLE_ETA_TITLE = '진성검도관 차량 안내';
  var SHUTTLE_REQ_STATUS = { pending: '대기 중', approved: '승인됨', rejected: '반려됨' };
  var SHUTTLE_LABELS = { ride: '차량 탑승', pickup: '직접 등하원', skip: '오늘 안 탐', off: '오늘 차량 없음' };
  var SHUTTLE_DAYS = ['월', '화', '수', '목', '금'];
  function normalizeShuttleDays(d) {
    if (!Array.isArray(d)) return SHUTTLE_DAYS.slice();
    return SHUTTLE_DAYS.filter(function (x) { return d.indexOf(x) >= 0; });
  }
  function kstWeekday() {
    var p = kstTodayIso().split('-');
    return WEEK[new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])).getDay()];
  }
  function shuttleDaysText(days) {
    var list = normalizeShuttleDays(days);
    if (list.length === 5) return '월~금';
    if (!list.length) return '요일 없음';
    return list.join('·');
  }
  function dayChipsHTML(attr, selected) {
    var sel = normalizeShuttleDays(selected);
    return SHUTTLE_DAYS.map(function (d) {
      var checked = sel.indexOf(d) >= 0;
      return '<label class="day-chip"><input type="checkbox" ' + attr + ' value="' + d + '"' + (checked ? ' checked' : '') + '><span>' + d + '</span></label>';
    }).join('');
  }
  var DOJO_LAT = 35.197, DOJO_LNG = 126.890;
  var shuttleStatus = {};   // studentId → 오늘 shuttle_daily 행 (등원 direction='in')
  var shuttleOutStatus = {}; // studentId → 오늘 shuttle_daily 하원 행 (direction='out')
  var shuttleRequests = []; // 내 자녀들의 탑승 위치 · 시간 변경 신청 목록
  var SHUTTLE_GEO = {};     // '권역|장소' → { lat, lng } | null (장소 지오코딩 캐시)
  var SHUTTLE_GEO_ADDR = {}; // '장소|힌트' → { lat, lng, label, address, source } | null
  var SHUTTLE_LIVE = { data: null, timer: null, map: null, dojoMarker: null, carMarker: null, pickupMarker: null, pickupPoint: null, pickupKey: '', fitKey: '', ticks: 0, lastFetch: 0 };
  var ADMIN_SHUTTLE = { rows: [], live: null, tracking: false, watchId: null, wakeLock: null, lastSentAt: 0, sentLat: null, sentLng: null, lastSentAtText: '',
    reqs: [], course: [], courseDirty: false, startTime: '15:30', geocoding: false,
    arriveTime: '15:50', arriveClass: '1', notifyPush: true, courseMeta: null,
    direction: 'in', part: 'all', departTime: '17:00', departClass: '1',
    geo: {}, courseMap: null, courseLine: null, courseRouteKey: '', courseRouteCache: {}, courseRouteSeq: 0 };
  var ADDKID_GEO = { lat: null, lng: null, label: '', query: '' };

  /* =============== 간편 로그인 (카톡 없는 아이 · 이름 + 4자리 번호) =============== */
  var PIN_KEY = 'jinseong-kendo-pin-v1';
  var PIN_SESSION = null;      // { name, pin, studentId } — 이름 + 4자리 번호 로그인 세션
  var pinPollTimer = null;     // 익명 로그인은 실시간 채널 대신 주기적으로 서버 재조회
  var PIN_POLL_MS = 30000;

  /* =============== 공통 유틸 =============== */
  var WEEK = ['일', '월', '화', '수', '목', '금', '토'];
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function isoDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function todayDate() { var n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); }
  function parseISO(s) { var p = s.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
  function fmtNow() { var n = new Date(); return pad(n.getHours()) + ':' + pad(n.getMinutes()); }
  function dateShort(s) { var d = parseISO(s); return (d.getMonth() + 1) + '월 ' + d.getDate() + '일 (' + WEEK[d.getDay()] + ')'; }
  function dateDot(s) { var d = parseISO(s); return (d.getMonth() + 1) + '.' + pad(d.getDate()) + ' (' + WEEK[d.getDay()] + ')'; }
  function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }

  /* =============== 데이터 =============== */
  // 로그인 전(비로그인) 화면에는 관원 데이터를 표시하지 않습니다 — 예시 관원 하드코딩 없음.
  // 실제 관원은 로그인 후 DB(students)에서 불러와 applyRealChildren() 이 채웁니다.
  var KIDS = {};
  var KID_ORDER = [];

  /* =============== 급수/단수 · 수련 레벨 · 칭찬 스티커 · 검도 장비 =============== */
  var RANK_OPTIONS = ['무급', '5급', '4급', '3급', '2급', '1급', '초단', '2단', '3단', '4단', '5단', '6단', '7단', '8단'];
  var LEVEL_NAMES = ['초심자', '수련생', '검객', '사범후보', '명인'];
  var PRAISE_REASONS = ['예의바른 인사', '큰 목소리 기합', '기본기 자세', '정리정돈'];
  var TAB_LABEL = { home: '홈', schedule: '일정안내', mission: '장비·미션', album: '수련앨범', admin: '관장님' };

  var GEAR = [
    { id: 'top',     name: '도복 상의', sub: '기본 지급 · 진성관 흰 도복 상의', req: 0 },
    { id: 'hakama',  name: '도복 하의', sub: '하카마 · 도복 상·하의 완성',      req: 5 },
    { id: 'shinai',  name: '죽도',      sub: '죽으로 만든 수련용 검',           req: 10 },
    { id: 'gasang',  name: '갑상',      sub: '진성관 珍 명패 · 호구 1단계',      req: 15 },
    { id: 'gap',     name: '갑',        sub: '가슴 보호대 · 호구 2단계',         req: 20 },
    { id: 'tenugui', name: '면수건',    sub: '호면 속에 쓰는 두건',             req: 25 },
    { id: 'koteL',   name: '호완 (좌)', sub: '왼손 호완 · 호구 3단계',           req: 30 },
    { id: 'koteR',   name: '호완 (우)', sub: '오른손 호완 · 호구 4단계',         req: 35 },
    { id: 'men',     name: '호면',      sub: '호구 풀세트 완성!',               req: 40 }
  ];
  var GEAR_IDS = GEAR.map(function (g) { return g.id; });
  function gearById(id) { for (var i = 0; i < GEAR.length; i++) if (GEAR[i].id === id) return GEAR[i]; return null; }
  function defaultEquipped() { return { top: true, hakama: false, shinai: false, gasang: false, gap: false, tenugui: false, koteL: false, koteR: false, men: false }; }

  var CLASS_LABEL = { kids: '초등부', youth: '중·고등부', adult: '성인부', event: '심사·대회' };
  var CLASS_FILTERS = [
    { key: 'all', label: '전체' },
    { key: 'kids', label: '초등부' },
    { key: 'youth', label: '중·고등부' },
    { key: 'adult', label: '성인부' },
    { key: 'event', label: '심사·대회' }
  ];

  // 공지·일정은 DB(notices_schedules)에서만 불러옵니다. 샘플 데이터는 넣지 않습니다.
  var NOTICES = [];
  var EVENTS = [];
  var EV_TYPE_LABEL = { exam: '심사', contest: '대회', closed: '휴관', event: '행사·특강', workshop: '강습회' };

  // 수련앨범은 DB(album_items)에서만 불러옵니다. 샘플 데이터는 넣지 않습니다.
  var BASE_ALBUM = [];

  /* =============== 상태 =============== */
  var STORAGE_KEY = 'jinseong-kendo-app-v1';
  // 로그인 전 기본 상태는 비어 있습니다 (관원 데이터 없음). 로그인 후 DB 값으로 채웁니다.
  var DEFAULT_STATE = {
    activeKid: null,
    attendance: {},
    customAlbum: [],
    albumSeen: false,
    // 급수/단수
    ranks: {},
    // 스티커: stickers = 현재 레벨 사이클 스티커(장비 해금 기준), lifetime = 누적 칭찬 스티커
    stickers: {},
    lifetime: {},
    // 수련 레벨과 달성 훈장(별)
    level: {},
    stars: {},
    levelLog: {},
    stickerLog: {},
    // 장비 9단계: 해금 목록 · 착용 상태
    gear: {},
    gearNews: {}
  };
  var state = loadState();
  var ui = {
    tab: 'home',
    noticeFrom: 'home',
    attSelectedDay: null,
    albumCls: 'all',
    albumDate: 'all',
    schedMonth: null,
    schedSelected: null,
    schedView: 'month',
    modalItem: null,
    modalPlaying: false,
    logExpanded: false,
    reason: {},
    levelUpFx: null,
    adminSec: 'dash',
    showInactive: false,
    attendQuery: '', attendClass: '전체', attendStatus: '전체', attendView: 'time',
    rosterQuery: '', rosterClass: '전체', rosterGender: '전체', rosterSort: 'name-asc'
  }; var levelFxTimer = null;

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function loadState() {
    var base = clone(DEFAULT_STATE);
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return base;
      var saved = JSON.parse(raw);
      if (saved && typeof saved === 'object') {
        base.activeKid = KIDS[saved.activeKid] ? saved.activeKid : base.activeKid;
        if (saved.attendance) {
          KID_ORDER.forEach(function (id) {
            var a = saved.attendance[id];
            if (a && ['none', 'in', 'out'].indexOf(a.status) >= 0) {
              base.attendance[id] = { status: a.status, inTime: a.inTime || null, outTime: a.outTime || null };
            }
          });
        }
        if (Array.isArray(saved.customAlbum)) base.customAlbum = saved.customAlbum;
        base.albumSeen = !!saved.albumSeen;
        KID_ORDER.forEach(function (id) {
          if (saved.ranks && RANK_OPTIONS.indexOf(saved.ranks[id]) >= 0) base.ranks[id] = saved.ranks[id];
          if (saved.stickers && typeof saved.stickers[id] === 'number' && saved.stickers[id] >= 0) base.stickers[id] = saved.stickers[id];
          if (saved.lifetime && typeof saved.lifetime[id] === 'number' && saved.lifetime[id] >= 0) base.lifetime[id] = saved.lifetime[id];
          if (saved.level && typeof saved.level[id] === 'number' && saved.level[id] >= 1) base.level[id] = saved.level[id];
          if (saved.stars && typeof saved.stars[id] === 'number' && saved.stars[id] >= 0) base.stars[id] = saved.stars[id];
          if (Array.isArray(saved.levelLog && saved.levelLog[id])) base.levelLog[id] = saved.levelLog[id];
          if (Array.isArray(saved.stickerLog && saved.stickerLog[id])) base.stickerLog[id] = saved.stickerLog[id];
          if (saved.gear && saved.gear[id] && Array.isArray(saved.gear[id].unlocked)) {
            base.gear[id].unlocked = saved.gear[id].unlocked.filter(function (g) { return GEAR_IDS.indexOf(g) >= 0; });
            if (base.gear[id].unlocked.indexOf('top') < 0) base.gear[id].unlocked.unshift('top');
            var eq = saved.gear[id].equipped || {};
            var defEq = defaultEquipped();
            GEAR_IDS.forEach(function (gid) {
              defEq[gid] = gid === 'top' ? true : !!eq[gid];
            });
            base.gear[id].equipped = defEq;
          }
          if (saved.gearNews) base.gearNews[id] = !!saved.gearNews[id];
        });
      }
    } catch (e) { /* noop */ }
    return base;
  }
  function saveState() {
    if (realMode) return; // 실서버 모드에서는 DB(RPC)가 저장소
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      // 용량 초과 시 업로드 이미지 데이터를 줄여 다시 저장
      try {
        var slim = clone(state);
        slim.customAlbum.forEach(function (it) { delete it.imageData; });
        localStorage.setItem(STORAGE_KEY, JSON.stringify(slim));
      } catch (e2) { /* noop */ }
    }
  }

  /* =============== 급수/단수 · 레벨 · 장비 도우미 =============== */
  /* ----- 성인부 구분 · 다음 단수 ----- */
  function isAdultFields(clsName, grade) {
    return String((clsName || '') + ' ' + (grade || '')).indexOf('성인') >= 0;
  }
  function kidIsAdult(kidId) {
    var k = KIDS[kidId];
    if (!k) return false;
    return isAdultFields(k.clsName, k.grade);
  }
  function nextRank(r) {
    var i = RANK_OPTIONS.indexOf(r);
    if (i < 0) return '5급';
    if (i >= RANK_OPTIONS.length - 1) return r;
    return RANK_OPTIONS[i + 1];
  }
  function phoneDigits(s) { return String(s == null ? '' : s).replace(/\D/g, ''); }
  function phoneFmt(s) {
    var d = phoneDigits(s);
    if (d.length === 11) return d.slice(0, 3) + '-' + d.slice(3, 7) + '-' + d.slice(7);
    if (d.length === 10) return d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6);
    return d;
  }

  /* =============== 성인부 승단 조건 (대한검도회 기준) =============== */
  /* 소요 연한: 초단→2단 1년 · 2단→3단 2년 · 3단→4단 3년 · 4단→5단 4년 · 5단→6단 5년 · 6단→7단 6년 · 7단→8단 10년 */
  var DAN_PROMO_YEARS = { '2단': 1, '3단': 2, '4단': 3, '5단': 4, '6단': 5, '7단': 6, '8단': 10 };
  var DAN_WORKSHOP_GOAL = 5;   // 5단 이상 중앙심사 대상: 최근 4년 정규 강습회 2회 이상(반기 1회)
  var DAN_WORKSHOP_NEED = 2;
  function danNumOf(rank) {
    var r = String(rank || '').trim();
    if (r === '초단') return 1;
    var m = /^([1-8])단$/.exec(r);
    return m ? Number(m[1]) : 0;
  }
  function nextDanGoal(rank) {
    var n = danNumOf(rank);
    if (!n || n >= 8) return null;
    return (n + 1) + '단';
  }
  function addYearsDate(d, years) { return new Date(d.getFullYear() + years, d.getMonth(), d.getDate()); }
  function ymdBetween(from, to) {
    var y = to.getFullYear() - from.getFullYear();
    var m = to.getMonth() - from.getMonth();
    var d = to.getDate() - from.getDate();
    if (d < 0) { m -= 1; d += new Date(to.getFullYear(), to.getMonth(), 0).getDate(); }
    if (m < 0) { y -= 1; m += 12; }
    return { y: y, m: m, d: d };
  }
  function ymdText(p) {
    if (p.y > 0 && p.m > 0) return p.y + '년 ' + p.m + '개월';
    if (p.y > 0) return p.y + '년';
    if (p.m > 0) return p.m + '개월';
    return Math.max(0, p.d) + '일';
  }
  function computeDanStatus(rank, acquiredAt, workshopCount) {
    var n = danNumOf(rank);
    if (!n) return { applicable: false };
    var wc = Math.max(0, Math.min(4, parseInt(workshopCount, 10) || 0));
    var goal = nextDanGoal(rank);
    if (!goal) {
      return { applicable: true, maxed: true, cur: rank, curNum: n, goal: null, goalNum: 0, years: 0,
        hasDate: !!acquiredAt, acquired: acquiredAt || '', metPeriod: true, periodPct: 100, periodText: n + '단은 최고 단수입니다.',
        elapsedText: '', dday: null, wsRequired: false, wc: wc, wMet: true, ready: false, missing: [] };
    }
    var years = DAN_PROMO_YEARS[goal] || 0;
    var goalNum = danNumOf(goal);
    var wsRequired = goalNum >= DAN_WORKSHOP_GOAL;
    var wMet = wc >= DAN_WORKSHOP_NEED;
    var today = todayDate();
    var hasDate = !!acquiredAt;
    var metPeriod = false, periodPct = 0, periodText = '', dday = null, elapsedText = '';
    if (hasDate) {
      var acq = parseISO(acquiredAt);
      var due = addYearsDate(acq, years);
      elapsedText = ymdText(ymdBetween(acq, today));
      metPeriod = today.getTime() >= due.getTime();
      if (metPeriod) {
        periodPct = 100;
        periodText = elapsedText + ' 경과 · 필요 ' + years + '년 · ✅ 소요 연한 충족!';
      } else {
        var total = Math.max(1, due.getTime() - acq.getTime());
        periodPct = Math.max(0, Math.min(100, Math.round((today.getTime() - acq.getTime()) / total * 100)));
        dday = Math.round((due.getTime() - today.getTime()) / 86400000);
        periodText = years + '년 중 ' + elapsedText + ' 경과 · D-' + dday;
      }
    } else {
      periodText = '단증 취득일을 입력하면 소요 연한을 계산해 드려요';
    }
    var missing = [];
    if (!hasDate) missing.push('단증 취득일 입력');
    else if (!metPeriod) missing.push('소요 연한 D-' + dday);
    if (wsRequired && !wMet) missing.push('강습회 ' + Math.max(0, DAN_WORKSHOP_NEED - wc) + '회 더 필요');
    var ready = hasDate && metPeriod && (!wsRequired || wMet);
    return {
      applicable: true, maxed: false, cur: rank, curNum: n, goal: goal, goalNum: goalNum, years: years,
      hasDate: hasDate, acquired: acquiredAt || '', metPeriod: metPeriod, periodPct: periodPct, periodText: periodText,
      elapsedText: elapsedText, dday: dday, wsRequired: wsRequired, wc: wc, wMet: wMet, ready: ready, missing: missing
    };
  }
  function kidLineName(kidId) {
    var k = KIDS[kidId];
    if (!k) return '관원';
    return kidIsAdult(kidId) ? k.name + ' 관원님' : k.name;
  }
  function kidSubline(kidId) {
    var k = KIDS[kidId];
    if (!k) return '';
    if (kidIsAdult(kidId)) return '성인부 · ' + rankOf(kidId);
    return [k.clsName, k.grade].filter(function (x) { return !!x; }).join(' · ');
  }
  function isLoggedIn() { return !!(authSession || PIN_SESSION); }

  function rankOf(kidId) { return state.ranks[kidId] || '무급'; }
  function rankClass(r) { return r === '무급' ? 'is-none' : /단$/.test(r) ? 'is-dan' : 'is-kyu'; }
  function rankBadgeHTML(r, extra) {
    return '<span class="grade-badge ' + rankClass(r) + (extra ? ' ' + extra : '') + '">' + esc(r) + '</span>';
  }
  function badgeHTML(kidId, extra) { return rankBadgeHTML(rankOf(kidId), extra); }
  function levelName(n) { return LEVEL_NAMES[Math.min(Math.max(n, 1), LEVEL_NAMES.length) - 1] || '명인'; }
  function withRo(word) {
    var c = word.charCodeAt(word.length - 1);
    if (c < 0xAC00 || c > 0xD7A3) return word + '으로';
    return word + (((c - 0xAC00) % 28) ? '으로' : '로');
  }
  function levelInfo(kidId) {
    var lv = state.level[kidId] || 1;
    return { level: lv, name: levelName(lv), stars: state.stars[kidId] || 0 };
  }
  function nextLevelName(kidId) { var n = (state.level[kidId] || 1) + 1; return 'Lv.' + n + ' ' + levelName(n); }
  /* ----- ⚡ 전투력 · 칭호(등급) ----- */
  var COMBAT_TITLES = [
    { min: 0, name: '🌱 수련 새싹' },
    { min: 500, name: '🔥 기합 충만' },
    { min: 1500, name: '⚔️ 날카로운 죽도' },
    { min: 3000, name: '🛡️ 호구 수호자' },
    { min: 5000, name: '🐉 진성관 검호' },
    { min: 8000, name: '👑 전설의 검객' }
  ];
  function rankBonusOf(rank) {
    var map = { '무급': 0, '10급': 0, '9급': 50, '8급': 80, '7급': 110, '6급': 140, '5급': 170, '4급': 200, '3급': 230, '2급': 270, '1급': 300,
      '초단': 350, '2단': 400, '3단': 450, '4단': 500, '5단': 550, '6단': 600, '7단': 650, '8단': 700 };
    return map[rank] || 0;
  }
  function fmtNum(n) { return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function combatPowerCalc(lifetime, unlockedN, level, rank) {
    return 100 + (Number(lifetime) || 0) * 50 + (Number(unlockedN) || 0) * 120 + (Math.max(1, Number(level) || 1) - 1) * 1000 + rankBonusOf(rank);
  }
  function combatPower(kidId) {
    var g = state.gear[kidId] || { unlocked: ['top'] };
    return combatPowerCalc(state.lifetime[kidId] || 0, (g.unlocked || []).length, state.level[kidId] || 1, state.ranks[kidId] || '무급');
  }
  function combatTitleInfo(power) {
    var cur = COMBAT_TITLES[0], next = null;
    for (var i = 0; i < COMBAT_TITLES.length; i++) if (power >= COMBAT_TITLES[i].min) cur = COMBAT_TITLES[i];
    for (var j = 0; j < COMBAT_TITLES.length; j++) if (COMBAT_TITLES[j].min > power) { next = COMBAT_TITLES[j]; break; }
    var pct = next ? Math.max(0, Math.min(100, Math.round((power - cur.min) / (next.min - cur.min) * 100))) : 100;
    return { cur: cur, next: next, left: next ? next.min - power : 0, pct: pct };
  }
  function combatStripHTML(kidId) {
    var p = combatPower(kidId), t = combatTitleInfo(p);
    return '<span class="combat-bolt">⚡</span>' +
      '<span class="combat-main"><small>전투력</small><strong>' + fmtNum(p) + '</strong></span>' +
      '<span class="combat-title">' + esc(t.cur.name) + '</span>' +
      '<span class="combat-next">' + (t.next ? ('다음 등급 ' + esc(t.next.name) + '까지 <b>' + fmtNum(t.left) + '점</b>!') : '👑 최고 등급 달성!') + '</span>';
  }
  function combatCardHTML(kidId) {
    var p = combatPower(kidId), t = combatTitleInfo(p);
    return '<div class="combat-card">' +
      '<div class="combat-card-top">' +
        '<div class="combat-power"><span class="cp-bolt">⚡</span><small>전투력</small><strong>' + fmtNum(p) + '</strong></div>' +
        '<span class="combat-card-title">' + esc(t.cur.name) + '</span>' +
      '</div>' +
      '<div class="combat-progress"><i style="width:' + t.pct + '%"></i></div>' +
      '<div class="combat-card-foot">' + (t.next ? ('다음 등급 ' + esc(t.next.name) + '까지 <b>' + fmtNum(t.left) + '점</b> 남았어요!') : '👑 최고 등급 달성! 진성관 최강 검객!') + '</div>' +
    '</div>';
  }
  function syncUnlocks(kidId) {
    var g = state.gear[kidId];
    var s = state.stickers[kidId] || 0;
    var newly = [];
    GEAR.forEach(function (it) {
      if (g.unlocked.indexOf(it.id) < 0 && s >= it.req) {
        g.unlocked.push(it.id);
        if (it.id === 'top') g.equipped.top = true;
        newly.push(it);
      }
    });
    return newly;
  }
  function nextGear(kidId) {
    var g = state.gear[kidId];
    for (var i = 0; i < GEAR.length; i++) {
      if (g.unlocked.indexOf(GEAR[i].id) < 0) return GEAR[i];
    }
    return null;
  }
  function unlockedCount(kidId) {
    var g = state.gear[kidId];
    var n = 0;
    GEAR_IDS.forEach(function (id) { if (g.unlocked.indexOf(id) >= 0) n++; });
    return n;
  }
  function updateMissionDot() {
    var dot = $('#missionTabDot');
    if (dot) dot.classList.toggle('off', !state.gearNews[state.activeKid]);
  }
  function renderUploadKidOptions() {
    var sel = $('#upKid');
    if (!sel) return;
    var cur = sel.value;
    var list = (sb && ADMIN.unlocked && ADMIN.roster.length)
      ? ADMIN.roster.map(function (s) { return { id: s.id, name: s.name, rank: s.rank }; })
      : KID_ORDER.map(function (id) { return { id: id, name: KIDS[id].name, rank: rankOf(id) }; });
    sel.innerHTML = '<option value="">전체 / 반 전체</option>' + list.map(function (k) {
      return '<option value="' + k.id + '">[' + esc(k.rank) + '] ' + esc(k.name) + '</option>';
    }).join('');
    sel.value = cur || '';
  }
  function refreshAll() {
    renderKidSwitch();
    renderHome();
    renderAdmin();
    renderUploadKidOptions();
    renderMission();
    updateMissionDot();
  }

  /* =============== 수련앨범 일러스트 (SVG) =============== */
  var sceneUid = 0;
  var PAL = {
    navy: { bg1: '#21477A', bg2: '#0F2342', floor: 'rgba(255,255,255,.08)', floorLine: 'rgba(255,255,255,.12)', fig: '#F3EAD9', accent: '#C9A55C', gane: 'rgba(15,35,66,.6)', pleat: 'rgba(15,35,66,.35)', decor: 'rgba(235,218,181,.16)', text: 'rgba(235,218,181,.55)' },
    dojo: { bg1: '#F6EBD5', bg2: '#E2CBA2', floor: '#D3B686', floorLine: 'rgba(15,35,66,.1)', fig: '#0F2342', accent: '#A8843D', gane: 'rgba(255,255,255,.55)', pleat: 'rgba(255,255,255,.3)', decor: 'rgba(168,132,61,.2)', text: 'rgba(15,35,66,.4)' },
    sky: { bg1: '#E6EFFA', bg2: '#C1D4EB', floor: '#AEC3DE', floorLine: 'rgba(15,35,66,.08)', fig: '#0F2342', accent: '#B08A45', gane: 'rgba(255,255,255,.55)', pleat: 'rgba(255,255,255,.3)', decor: 'rgba(168,132,61,.22)', text: 'rgba(15,35,66,.35)' }
  };

  function kendoFigure(x, y, s, flip, arm, p) {
    var f = p.fig, a = p.accent;
    var arms = '';
    var shinai = '';
    if (arm === 'up') {
      arms = '<path d="M-19 -102 Q-40 -118 -24 -136" stroke="' + f + '" stroke-width="12" fill="none" stroke-linecap="round"/>' +
             '<path d="M19 -102 Q40 -124 27 -138" stroke="' + f + '" stroke-width="12" fill="none" stroke-linecap="round"/>';
      shinai = '<path d="M4 -138 L60 -178" stroke="' + a + '" stroke-width="5" stroke-linecap="round"/>' +
               '<path d="M22 -151 l4 5 M36 -161 l4 5 M50 -171 l4 5" stroke="' + p.bg2 + '" stroke-width="1.6" stroke-linecap="round" opacity=".55"/>';
    } else if (arm === 'forward') {
      arms = '<path d="M19 -102 Q40 -102 49 -114" stroke="' + f + '" stroke-width="12" fill="none" stroke-linecap="round"/>' +
             '<path d="M-19 -102 Q4 -90 32 -104" stroke="' + f + '" stroke-width="12" fill="none" stroke-linecap="round"/>';
      shinai = '<path d="M48 -110 L112 -132" stroke="' + a + '" stroke-width="5" stroke-linecap="round"/>' +
               '<path d="M66 -117 l2 6 M84 -123 l2 6 M102 -129 l2 6" stroke="' + p.bg2 + '" stroke-width="1.6" stroke-linecap="round" opacity=".55"/>';
    } else {
      arms = '<path d="M-19 -102 Q-34 -82 -27 -60" stroke="' + f + '" stroke-width="12" fill="none" stroke-linecap="round"/>' +
             '<path d="M19 -102 Q34 -82 27 -60" stroke="' + f + '" stroke-width="12" fill="none" stroke-linecap="round"/>';
      shinai = '<path d="M27 -61 L62 -8" stroke="' + a + '" stroke-width="5" stroke-linecap="round"/>' +
               '<path d="M38 -43 l5 -4 M47 -30 l5 -4 M56 -18 l5 -4" stroke="' + p.bg2 + '" stroke-width="1.6" stroke-linecap="round" opacity=".55"/>';
    }
    return '<g transform="translate(' + x + ' ' + y + ') scale(' + (flip ? -s : s) + ' ' + s + ')">' +
      '<ellipse cx="0" cy="4" rx="38" ry="8" fill="rgba(8,18,36,.18)"/>' +
      '<path d="M-30 0 C-25 -22 -21 -48 -18 -68 L18 -68 C21 -48 25 -22 30 0 Z" fill="' + f + '"/>' +
      '<path d="M-11 -60 L-17 -5 M0 -62 L0 -5 M11 -60 L17 -5" stroke="' + p.pleat + '" stroke-width="1.8" fill="none"/>' +
      '<rect x="-23" y="-108" width="46" height="42" rx="9" fill="' + f + '"/>' +
      '<rect x="-23" y="-70" width="46" height="4" rx="2" fill="' + a + '" opacity=".85"/>' +
      arms + shinai +
      '<path d="M-20 -122 C-20 -144 -9 -153 0 -153 C9 -153 20 -144 20 -122 Z" fill="' + f + '"/>' +
      '<g stroke="' + p.gane + '" stroke-width="1.5" fill="none">' +
      '<path d="M-4 -124 V-105 M4 -124 V-105 M-11 -119 H11 M-11 -112 H11"/></g>' +
      '</g>';
  }

  function sceneSVG(scene, cls) {
    var p;
    var palName = {
      swing: 'dojo', duel: 'navy', exam: 'sky', group: 'dojo', swing2: 'navy', group2: 'sky', trophy: 'dojo', upload: 'navy'
    }[scene] || 'navy';
    if (scene === 'upload') palName = cls === 'kids' || cls === 'event' ? 'dojo' : 'navy';
    p = PAL[palName];
    var id = 'sc' + (++sceneUid);
    var out = '<svg class="scene" viewBox="0 0 400 225" preserveAspectRatio="xMidYMid slice" aria-hidden="true">' +
      '<defs><linearGradient id="' + id + '" x1="0" y1="0" x2="0.4" y2="1">' +
      '<stop offset="0" stop-color="' + p.bg1 + '"/><stop offset="1" stop-color="' + p.bg2 + '"/></linearGradient></defs>' +
      '<rect width="400" height="225" fill="url(#' + id + ')"/>';

    if (scene === 'swing') {
      out += '<circle cx="322" cy="58" r="46" fill="' + p.decor + '"/>' +
        '<circle cx="322" cy="58" r="64" fill="none" stroke="' + p.decor + '" stroke-width="1.5" stroke-dasharray="4 7"/>' +
        '<text x="30" y="210" font-family="serif" font-size="120" font-weight="900" fill="' + p.decor + '">珍</text>' +
        '<path d="M95 128 Q120 86 168 78" stroke="' + p.accent + '" stroke-width="3" fill="none" stroke-linecap="round" opacity=".55"/>' +
        '<path d="M82 140 Q112 92 172 82" stroke="' + p.accent + '" stroke-width="2" fill="none" stroke-linecap="round" opacity=".3"/>';
    } else if (scene === 'swing2') {
      out += '<circle cx="78" cy="62" r="52" fill="' + p.decor + '"/>' +
        '<text x="286" y="208" font-family="serif" font-size="120" font-weight="900" fill="' + p.decor + '">珍</text>' +
        '<path d="M210 62 L330 46" stroke="' + p.accent + '" stroke-width="2" opacity=".5"/>' +
        '<path d="M214 74 L302 63" stroke="' + p.accent + '" stroke-width="1.5" opacity=".3"/>';
    } else if (scene === 'duel') {
      out += '<circle cx="200" cy="92" r="78" fill="none" stroke="' + p.decor + '" stroke-width="1.5" stroke-dasharray="5 8"/>' +
        '<circle cx="200" cy="92" r="56" fill="' + p.decor + '" opacity=".5"/>' +
        '<text x="22" y="210" font-family="serif" font-size="112" font-weight="900" fill="' + p.decor + '">珍</text>';
    } else if (scene === 'exam') {
      out += '<circle cx="200" cy="96" r="80" fill="' + p.decor + '"/>' +
        '<circle cx="200" cy="96" r="94" fill="none" stroke="' + p.accent + '" stroke-width="2" stroke-dasharray="3 8" opacity=".6"/>' +
        '<path d="M40 46 H360" stroke="' + p.accent + '" stroke-width="2" opacity=".35"/>' +
        '<text x="200" y="42" text-anchor="middle" font-family="\'Noto Serif KR\', serif" font-size="17" font-weight="900" fill="' + p.text + '" letter-spacing="6">제29회 정기 승급심사</text>' +
        '<text x="352" y="212" font-family="serif" font-size="92" font-weight="900" fill="' + p.decor + '">珍</text>';
    } else if (scene === 'group') {
      out += '<circle cx="318" cy="56" r="44" fill="' + p.decor + '"/>' +
        '<text x="24" y="210" font-family="serif" font-size="112" font-weight="900" fill="' + p.decor + '">珍</text>' +
        '<path d="M60 34 H145" stroke="' + p.accent + '" stroke-width="2" opacity=".35"/>';
    } else if (scene === 'group2') {
      out += '<circle cx="200" cy="44" r="34" fill="' + p.decor + '"/>' +
        '<path d="M0 40 H400" stroke="' + p.accent + '" stroke-width="2" opacity=".25"/>' +
        '<text x="330" y="212" font-family="serif" font-size="96" font-weight="900" fill="' + p.decor + '">珍</text>';
    } else if (scene === 'trophy') {
      out += '<circle cx="200" cy="96" r="84" fill="' + p.decor + '"/>' +
        '<g fill="' + p.accent + '" opacity=".5"><circle cx="70" cy="46" r="5"/><circle cx="104" cy="28" r="3.5"/><circle cx="310" cy="40" r="5"/><circle cx="340" cy="72" r="3.5"/><circle cx="56" cy="90" r="3"/><circle cx="350" cy="120" r="3"/></g>' +
        '<text x="40" y="212" font-family="serif" font-size="110" font-weight="900" fill="' + p.decor + '">珍</text>';
    } else { /* upload placeholder */
      out += '<circle cx="200" cy="95" r="66" fill="' + p.decor + '"/>' +
        '<ellipse cx="200" cy="184" rx="74" ry="10" fill="rgba(8,18,36,.22)"/>' +
        '<g transform="translate(200 94)" fill="none" stroke="' + p.fig + '" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" opacity=".85">' +
        '<rect x="-42" y="-28" width="84" height="58" rx="11"/><path d="M-16 -28 l7 -12 h18 l7 12"/><circle cx="0" cy="1" r="15"/></g>' +
        '<text x="26" y="210" font-family="serif" font-size="86" font-weight="900" fill="' + p.decor + '">珍</text>';
    }

    out += '<rect x="0" y="168" width="400" height="57" fill="' + p.floor + '"/>' +
      '<path d="M0 180 H400 M0 196 H400 M0 212 H400" stroke="' + p.floorLine + '" stroke-width="1"/>';

    if (scene === 'swing') {
      out += kendoFigure(200, 176, 0.8, false, 'up', p);
    } else if (scene === 'swing2') {
      out += kendoFigure(196, 176, 0.82, false, 'down', p);
    } else if (scene === 'duel') {
      out += kendoFigure(142, 176, 0.76, false, 'forward', p) + kendoFigure(262, 176, 0.76, true, 'forward', p);
    } else if (scene === 'exam') {
      out += kendoFigure(160, 178, 0.72, false, 'down', p) + kendoFigure(252, 178, 0.72, true, 'down', p);
      out += '<g transform="translate(326 150)"><circle r="19" fill="' + p.accent + '"/><path d="M-8 1 l6 6 11 -12" stroke="#fff" stroke-width="3.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></g>';
    } else if (scene === 'group') {
      out += kendoFigure(156, 176, 0.84, false, 'down', p) + kendoFigure(262, 178, 0.56, true, 'up', p);
    } else if (scene === 'group2') {
      out += kendoFigure(118, 176, 0.64, false, 'up', p) + kendoFigure(206, 176, 0.7, false, 'forward', p) + kendoFigure(296, 176, 0.64, true, 'up', p);
    } else if (scene === 'trophy') {
      out += '<g transform="translate(200 96)">' +
        '<path d="M-34 -44 H34 V-12 C34 14 16 26 0 26 C-16 26 -34 14 -34 -12 Z" fill="' + p.accent + '"/>' +
        '<path d="M-34 -36 H-52 C-52 -10 -42 -2 -30 -2 M34 -36 H52 C52 -10 42 -2 30 -2" fill="none" stroke="' + p.accent + '" stroke-width="6" stroke-linecap="round"/>' +
        '<rect x="-8" y="26" width="16" height="20" fill="' + p.accent + '"/>' +
        '<rect x="-28" y="46" width="56" height="10" rx="4" fill="' + p.accent + '"/>' +
        '<text x="0" y="4" text-anchor="middle" font-family="serif" font-size="30" font-weight="900" fill="#fff">珍</text>' +
        '</g>' + kendoFigure(92, 176, 0.6, false, 'up', p) + kendoFigure(306, 176, 0.6, true, 'up', p);
    }
    out += '</svg>';
    return out;
  }

  function thumbInner(item) {
    if (item.imageUrl) {
      if (item.type === 'video' && /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(item.imageUrl)) {
        return '<video class="scene" src="' + esc(item.imageUrl) + '" muted playsinline preload="metadata"></video>';
      }
      return '<img class="scene" src="' + esc(item.imageUrl) + '" alt="">';
    }
    if (item.videoUrl) {
      var yid = youtubeId(item.videoUrl);
      if (yid) return '<img class="scene" src="https://img.youtube.com/vi/' + yid + '/hqdefault.jpg" alt="">';
    }
    if (item.imageData) return '<img class="scene" src="' + esc(item.imageData) + '" alt="">';
    return sceneSVG(item.scene || 'upload', item.cls);
  }
  function youtubeId(url) {
    var m = String(url || '').match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/))([\w-]{11})/);
    return m ? m[1] : null;
  }
  function youtubeEmbed(url) {
    var id = youtubeId(url);
    return id ? 'https://www.youtube.com/embed/' + id + '?rel=0&playsinline=1' : null;
  }

  /* =============== 탭 전환 =============== */
  function switchTab(name, opts) {
    opts = opts || {};
    if (['home', 'schedule', 'mission', 'album', 'notice', 'admin'].indexOf(name) < 0) name = 'home';
    if (name === 'notice' && ui.tab && ui.tab !== 'notice') ui.noticeFrom = ui.tab;
    ui.tab = name;
    $all('.view').forEach(function (v) { v.hidden = v.id !== 'view-' + name; });
    $all('.tab').forEach(function (t) {
      var on = t.getAttribute('data-tab') === name;
      t.classList.toggle('on', on);
      if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
    });
    var kidSwitch = $('#kidSwitch');
    kidSwitch.style.display = (name === 'admin' || !KID_ORDER.length) ? 'none' : '';
    if (name === 'album') {
      if (!state.albumSeen) { state.albumSeen = true; saveState(); }
      $('#albumTabDot').classList.add('off');
      renderAlbum();
    }
    if (name === 'mission') {
      if (state.gearNews[state.activeKid]) { state.gearNews[state.activeKid] = false; saveState(); }
      updateMissionDot();
      renderMission();
    }
    if (name === 'admin') renderAdmin();
    if (name === 'schedule') renderSchedule();
    if (name === 'notice') {
      var back = $('#noticeBack');
      if (back) back.textContent = '← ' + withRo(TAB_LABEL[ui.noticeFrom] || '홈');
      renderNotices(opts.openId);
    }
    if (name === 'home') renderHome();
    updateDirectorSwitchUI();
    if (!opts.keepScroll) window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  }

  /* =============== 헤더: 관원 전환 =============== */
  function renderKidSwitch() {
    var box = $('#kidSwitch');
    if (!box) return;
    box.style.display = (!KID_ORDER.length || ui.tab === 'admin') ? 'none' : '';
    box.innerHTML = KID_ORDER.map(function (id) {
      var k = KIDS[id];
      var st = state.attendance[id].status;
      var active = state.activeKid === id;
      return '<button type="button" class="kid-btn' + (active ? ' active' : '') + '" role="tab" aria-selected="' + active + '" data-kid="' + id + '">' +
        '<span class="kid-avatar">' + k.initial + '</span>' +
        '<span class="k-text"><span class="k-name">' + badgeHTML(id, 'is-sm') + '<span>' + k.name + '</span></span><span class="k-grade">' + esc(kidSubline(id)) + '</span></span>' +
        '<i class="kid-status-dot ' + st + '" title="등하원 상태"></i>' +
        '</button>';
    }).join('');
    $all('.kid-btn', box).forEach(function (b) {
      b.addEventListener('click', function () {
        state.activeKid = b.getAttribute('data-kid');
        saveState();
        renderKidSwitch();
        renderHome();
        updateMissionDot();
        if (ui.tab === 'mission') renderMission();
        if (ui.tab === 'schedule') renderSchedule();
      });
    });
  }

  /* =============== 로그인 전(비로그인) · 관원 미연결 안내 =============== */
  function isDirectorGuest() {
    return !!((PIN_SESSION && PIN_SESSION.director) || (ADMIN.unlocked && ADMIN.role === 'director') || ADMIN.sessionBound);
  }
  function guestNotice(kind) {
    if (isDirectorGuest()) {
      return {
        title: '관장님 계정에는 연결된 관원이 없어요',
        desc: '관원·학부모가 카카오 로그인 또는 이름 + 4자리 번호로 로그인하면 ' +
          (kind === 'mission' ? '칭찬 스티커와 장비·미션 현황이' : '출결·차량·수련앨범·장비 현황이') + ' 여기에 표시됩니다.',
        login: false
      };
    }
    if (isLoggedIn()) {
      return {
        title: '아직 연결된 관원이 없어요',
        desc: '위의 로그인 카드에서 관원을 연결하거나, 도장에 신규 관원 등록을 신청해 주세요.',
        login: false
      };
    }
    if (kind === 'mission') {
      return {
        title: '로그인하면 내 아이(관원)의 출결·차량·수련앨범·장비 현황을 실시간으로 확인할 수 있어요',
        desc: '칭찬 스티커와 검도 장비 9단계, 이번 달 출석 미션은 로그인 후 내 관원 화면에서 확인할 수 있어요.',
        login: true
      };
    }
    return {
      title: '로그인하면 내 아이(관원)의 출결·차량·수련앨범·장비 현황을 실시간으로 확인할 수 있어요',
      desc: '카카오 로그인 또는 이름 + 4자리 번호로 로그인해 주세요. 로그인 전에도 일정안내와 공지사항은 바로 볼 수 있어요.',
      login: true
    };
  }
  function guestCardHTML(kind) {
    var g = guestNotice(kind);
    var badgeTxt = isDirectorGuest() ? '관장님' : (isLoggedIn() ? '관원 미연결' : '로그인 전');
    var badgeOff = isLoggedIn() || isDirectorGuest();
    return '<div class="guest-top"><span class="guest-eyebrow">JINSEONG KENDO · MEMBER</span>' +
        '<span class="guest-badge' + (badgeOff ? ' is-off' : '') + '">' + badgeTxt + '</span></div>' +
      (kind === 'mission'
        ? '<span class="guest-ic" aria-hidden="true">🎒</span>'
        : '<span class="guest-ic is-kendo-men"><img src="assets/gear-9-men.png" alt="검도 호면" class="guest-ic-img"></span>') +
      '<h2 class="guest-title">' + g.title + '</h2>' +
      '<p class="guest-desc">' + g.desc + '</p>' +
      (g.login ? '<button type="button" class="btn btn-navy btn-block js-guest-login">로그인하기</button>' : '');
  }
  function bindGuestLogin(root) {
    $all('.js-guest-login', root).forEach(function (b) {
      b.addEventListener('click', function () { openLoginModal(); });
    });
  }
  function renderGuestHome() {
    var card = $('#todayCard');
    if (card) {
      card.classList.add('is-guest');
      card.innerHTML = guestCardHTML('home');
      bindGuestLogin(card);
    }
    var sc = $('#shuttleCard');
    if (sc && (!sc.hidden || sc.innerHTML)) { sc.hidden = true; sc.innerHTML = ''; sc.removeAttribute('data-built'); destroyShuttleMap(); }
    var ec = $('#adultExamCard'); if (ec) { ec.hidden = true; ec.innerHTML = ''; ec.onclick = null; ec.onkeydown = null; }
    var dc = $('#adultDanCard'); if (dc) { dc.hidden = true; dc.innerHTML = ''; }
    var ac = $('#attendanceCard'); if (ac) ac.hidden = true;
    var pc = $('#pushCard'); if (pc) pc.hidden = true;
    updateModeNote();
  }

  /* =============== 홈: 오늘의 등·하원 =============== */
  function renderHome() {
    var kid = KIDS[state.activeKid];
    if (!kid) { renderGuestHome(); return; }
    var card = $('#todayCard');
    if (card) card.classList.remove('is-guest');
    var ac = $('#attendanceCard'); if (ac) ac.hidden = false;
    var pc = $('#pushCard'); if (pc) pc.hidden = false;
    var att = state.attendance[state.activeKid] || { status: 'none', inTime: null, outTime: null };
    var now = todayDate();
    var todayLabel = (now.getMonth() + 1) + '월 ' + now.getDate() + '일 ' + WEEK[now.getDay()] + '요일 · 오늘';

    // 성인부 관원: 등·하원 타임라인 대신 출석 완료/전 + 이번 달 수련 횟수 + 다음 심사 카드
    if (kidIsAdult(state.activeKid)) {
      renderAdultHome(kid, att, todayLabel);
      renderAdultExamCard();
      renderAdultDanCard();
      renderAttendance();
      renderShuttleCard();
      return;
    }

    var badge, sTitle, sSub, sTimeVal, sTimeLabel, sIcon;
    if (att.status === 'in') {
      badge = '<span class="status-badge in">수련 중</span>';
      sTitle = '수련 중이에요';
      sSub = '관장님과 함께 수련하고 있어요';
      sTimeVal = att.inTime || '--:--'; sTimeLabel = '등원';
      sIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 4.5 20 12l-7 7.5"/><path d="M4 12h15"/></svg>';
    } else if (att.status === 'out') {
      badge = '<span class="status-badge out">하원 완료</span>';
      sTitle = '하원 완료';
      sSub = '오늘 수련을 잘 마치고 귀가했어요';
      sTimeVal = att.outTime || '--:--'; sTimeLabel = '하원';
      sIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
    } else {
      badge = '<span class="status-badge none">등원 전</span>';
      sTitle = '아직 등원 전이에요';
      sSub = '오늘 수련은 ' + kid.classTime + '에 시작합니다';
      sTimeVal = '16:00'; sTimeLabel = '수련 시작';
      sIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>';
    }

    var inDone = att.status === 'in' || att.status === 'out';
    var outDone = att.status === 'out';

    var html =
      '<div class="today-top">' +
        '<span class="today-date">' + todayLabel + '</span>' +
        badge +
      '</div>' +
      '<div class="today-kid">' +
        '<span class="kid-avatar-lg">' + kid.initial + '</span>' +
        '<span><strong>' + badgeHTML(state.activeKid) + '<span>' + kid.name + '</span></strong><small>' + kid.clsName + ' · ' + kid.grade + ' · ' + kid.classTime + '</small></span>' +
      '</div>' +
      '<div class="combat-strip">' + combatStripHTML(state.activeKid) + '</div>' +
      '<div class="status-hero ' + att.status + '">' +
        '<span class="status-icon">' + sIcon + '</span>' +
        '<div><div class="s-title">' + sTitle + '</div><div class="s-sub">' + sSub + '</div></div>' +
        '<div class="s-time"><strong>' + sTimeVal + '</strong><small>' + sTimeLabel + '</small></div>' +
      '</div>' +
      '<div class="timeline ' + (att.status === 'out' ? 'p2' : att.status === 'in' ? 'p1' : '') + '">' +
        '<div class="tl-step ' + (inDone ? 'done' : '') + '">' +
          '<span class="tl-dot"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></span>' +
          '<span class="tl-label">등원</span>' +
          '<span class="tl-time">' + (att.inTime || '--:--') + '</span>' +
        '</div>' +
        '<div class="tl-step ' + (outDone ? 'done out' : (att.status === 'in' ? 'active' : '')) + '">' +
          '<span class="tl-dot"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></span>' +
          '<span class="tl-label">하원</span>' +
          '<span class="tl-time">' + (att.outTime || '--:--') + '</span>' +
        '</div>' +
      '</div>' +
      '<div class="today-foot">' +
        '<span><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5.5" width="16" height="15" rx="3"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/></svg>오늘 수련 <b>' + kid.clsName + ' ' + kid.classTime + '</b></span>' +
        '<span>진성검도관 · 매곡동</span>' +
      '</div>';
    $('#todayCard').innerHTML = html;

    renderAdultExamCard();
    renderAdultDanCard();
    renderAttendance();
    renderShuttleCard();
  }

  /* =============== 홈: 성인부 유단자 승단 조건(소요 연한 · 강습회) 체크 카드 =============== */
  function danInfoOf(id) {
    var k = KIDS[id] || {};
    return { acquiredAt: k.danAcquiredAt || '', count: Number(k.workshopCount || 0), notes: k.workshopNotes || '' };
  }
  function danBadgeHTML(st) {
    if (!st || !st.applicable) return '';
    if (st.maxed) return '<span class="dan-badge is-none">최고 단수</span>';
    if (st.ready) return '<span class="dan-badge ok">🎉 ' + (st.goalNum >= DAN_WORKSHOP_GOAL ? '중앙심사 응시 가능' : '승단 조건 충족') + '</span>';
    return '<span class="dan-badge need">' + (st.missing.length ? ('조건 ' + st.missing.length + '개 남음') : '확인 필요') + '</span>';
  }
  function danResultText(st) {
    if (st.maxed) return '최고 단수입니다. 다음 승단 심사가 없습니다.';
    if (st.ready) return st.goalNum >= DAN_WORKSHOP_GOAL ? '🎉 중앙심사 응시 조건 충족!' : '🎉 승단 심사 조건 충족!';
    return '아직 부족해요 — ' + (st.missing.join(' · ') || '기록을 확인해 주세요');
  }
  function danItemHTML(st, info) {
    var periodDone = st.hasDate && st.metPeriod;
    var wDone = !st.wsRequired || st.wMet;
    var wPct = Math.max(0, Math.min(100, Math.round(st.wc / DAN_WORKSHOP_NEED * 100)));
    var noteLine = info.notes
      ? ('수료 메모: ' + esc(info.notes))
      : (st.wsRequired ? '수료 메모가 아직 없습니다' : '강습회 조건은 5단 이상 중앙심사부터 적용돼요');
    return '<div class="dan-item' + (periodDone ? ' is-done' : '') + '">' +
        '<div class="dan-item-top">' +
          '<span class="dan-label">📅 소요 연한 <small>단증 취득일부터 ' + st.years + '년</small></span>' +
          '<span class="dan-val' + (periodDone ? ' ok' : '') + '">' + (periodDone ? '✅ 충족' : (st.hasDate ? 'D-' + st.dday : '미입력')) + '</span>' +
        '</div>' +
        '<div class="dan-bar"><i style="width:' + st.periodPct + '%"></i></div>' +
        '<p class="dan-desc">' + esc(st.periodText) + '</p>' +
      '</div>' +
      '<div class="dan-item' + (st.wsRequired && wDone ? ' is-done' : '') + '">' +
        '<div class="dan-item-top">' +
          '<span class="dan-label">🥋 정규 강습회 <small>최근 4년 ' + DAN_WORKSHOP_NEED + '회 이상</small></span>' +
          '<span class="dan-val' + (st.wsRequired && st.wMet ? ' ok' : '') + '">' + st.wc + ' / ' + DAN_WORKSHOP_NEED + '회' + (st.wsRequired ? (st.wMet ? ' ✅' : '') : '') + '</span>' +
        '</div>' +
        (st.wsRequired ? '<div class="dan-bar"><i style="width:' + wPct + '%"></i></div>' : '') +
        '<p class="dan-desc">' + noteLine + '</p>' +
        (st.wsRequired ? '<p class="dan-sub">연 최대 2회 — 상반기(1~6월) 1회 · 하반기(7~12월) 1회만 인정</p>' : '') +
      '</div>';
  }
  function renderAdultDanCard() {
    var box = $('#adultDanCard');
    if (!box) return;
    var id = state.activeKid;
    if (!kidIsAdult(id) || !danNumOf(rankOf(id))) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    var info = danInfoOf(id);
    var st = computeDanStatus(rankOf(id), info.acquiredAt, info.count);
    var editLabel = (st.hasDate || info.count) ? '내 단증일 · 강습회 기록 수정' : '단증 취득일 입력하기';
    var html = '<div class="dan-head">' +
        '<div>' +
          '<span class="dan-eyebrow">DAN PROMOTION · 승단 조건</span>' +
          (st.maxed
            ? '<h2 class="dan-title"><b>' + esc(st.cur) + '</b> 최고 단수</h2>'
            : '<h2 class="dan-title"><b>' + esc(st.cur) + '</b><span class="dan-arrow">→</span><b class="is-goal">' + esc(st.goal) + '</b> 도전<small>' + (st.goalNum >= DAN_WORKSHOP_GOAL ? '중앙심사 · 연 2회' : '승단 심사') + '</small></h2>') +
        '</div>' +
        danBadgeHTML(st) +
      '</div>';
    if (st.maxed) {
      html += '<p class="dan-desc">' + esc(danResultText(st)) + '</p>';
    } else {
      html += danItemHTML(st, info) +
        '<p class="dan-result ' + (st.ready ? 'ok' : 'need') + '">' + esc(danResultText(st)) + '</p>';
    }
    html += '<button type="button" class="btn btn-outline-navy btn-sm dan-edit-btn" data-dan-edit="1">' + esc(editLabel) + '</button>';
    box.innerHTML = html;
  }

  /* ----- 성인부 유단자 본인: 단증일 · 강습회 기록 모달 ----- */
  function danFormMsg(text) { var m = $('#danFormMsg'); if (m) { m.textContent = text || ''; m.hidden = !text; } }
  function openDanModal() {
    var m = $('#danModal');
    if (!m) return;
    var id = state.activeKid;
    var k = KIDS[id];
    if (!k) return;
    var info = danInfoOf(id);
    var cur = rankOf(id);
    var st = computeDanStatus(cur, info.acquiredAt, info.count);
    var sub = $('#danModalSub');
    if (sub) sub.textContent = k.name + ' 관원님 · ' + cur + (st.goal ? (' → ' + st.goal + ' 도전 · 소요 연한 ' + st.years + '년') : ' (최고 단수)');
    var di = $('#danDateInput');
    if (di) { di.value = info.acquiredAt || ''; di.max = isoDate(todayDate()); }
    var ci = $('#danCountInput'); if (ci) ci.value = String(Math.max(0, Math.min(4, info.count || 0)));
    var ni = $('#danNotesInput'); if (ni) ni.value = info.notes || '';
    danFormMsg('');
    m.hidden = false;
  }
  function closeDanModal() { var m = $('#danModal'); if (m) m.hidden = true; }
  function applyDanFieldsToKid(id, row) {
    var acquired = (row && row.dan_acquired_at) || '';
    var count = Number((row && row.workshop_count) || 0);
    var notes = (row && row.workshop_notes) || '';
    if (KIDS[id]) { KIDS[id].danAcquiredAt = acquired; KIDS[id].workshopCount = count; KIDS[id].workshopNotes = notes; }
    (myChildren || []).forEach(function (c) {
      if (c.id === id) { c.dan_acquired_at = acquired; c.workshop_count = count; c.workshop_notes = notes; }
    });
  }
  function handleDanFormSubmit(e) {
    e.preventDefault();
    var id = state.activeKid;
    var k = KIDS[id];
    if (!k) return;
    var dateVal = (($('#danDateInput') && $('#danDateInput').value) || '').trim();
    var countVal = parseInt((($('#danCountInput') && $('#danCountInput').value) || '0'), 10);
    if (isNaN(countVal) || countVal < 0 || countVal > 4) countVal = 0;
    var notesVal = (($('#danNotesInput') && $('#danNotesInput').value) || '').trim();
    if (dateVal && dateVal > isoDate(todayDate())) { danFormMsg('단증 취득일은 오늘 이후로 설정할 수 없습니다.'); return; }
    danFormMsg('');
    if (!realMode || !sb || !myChildren.length) { danFormMsg('실서버 로그인 후 저장할 수 있습니다.'); return; }
    var btn = $('#danSaveBtn');
    if (btn) { btn.disabled = true; btn.textContent = '저장 중…'; }
    var pinMode = PIN_SESSION && !authSession;
    rpcCall('update_my_dan_info', {
      p_student_id: id,
      p_dan_acquired_at: dateVal || null,
      p_workshop_count: countVal,
      p_workshop_notes: notesVal || null,
      p_pin_name: pinMode ? PIN_SESSION.name : null,
      p_pin: pinMode ? PIN_SESSION.pin : null
    }).then(function (row) {
      if (row) applyDanFieldsToKid(id, row);
      closeDanModal();
      renderHome();
      showToast(k.name + ' 승단 조건 기록 저장 완료');
    }).catch(function (err) {
      danFormMsg((err && err.message) || '저장에 실패했습니다.');
    }).then(function () { if (btn) { btn.disabled = false; btn.textContent = '저장'; } });
  }

  /* =============== 홈: 성인부 관원 전용 =============== */
  function renderAdultHome(kid, att, todayLabel) {
    var id = state.activeKid;
    var startTime = String(kid.classTime || '').split(/[–~\-]/)[0].replace(/\s+/g, '');
    var badge, sTitle, sSub, sTimeVal, sTimeLabel, sIcon;
    if (att.status === 'in') {
      badge = '<span class="status-badge in">수련 중</span>';
      sTitle = '오늘 수련 출석 완료';
      sSub = '입관 ' + (att.inTime || '--:--') + ' · 수련 중';
      sTimeVal = att.inTime || '--:--'; sTimeLabel = '입관';
      sIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 4.5 20 12l-7 7.5"/><path d="M4 12h15"/></svg>';
    } else if (att.status === 'out') {
      badge = '<span class="status-badge out">출석 완료</span>';
      sTitle = '오늘 수련 출석 완료';
      sSub = '입관 ' + (att.inTime || '--:--') + (att.outTime ? ' · 퇴관 ' + att.outTime : '');
      sTimeVal = att.outTime || '--:--'; sTimeLabel = '퇴관';
      sIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
    } else {
      badge = '<span class="status-badge none">출석 전</span>';
      sTitle = '오늘 수련 출석 전';
      sSub = startTime ? ('오늘 수련은 ' + kid.classTime + '에 시작합니다') : '관장님이 출석을 처리하면 여기에 표시됩니다';
      sTimeVal = startTime || '--:--'; sTimeLabel = '수련 시작';
      sIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>';
    }
    var stats = attendanceStats(id);
    var curRank = rankOf(id);
    var goalRank = nextRank(curRank);
    var html =
      '<div class="today-top">' +
        '<span class="today-date">' + todayLabel + '</span>' +
        badge +
      '</div>' +
      '<div class="today-kid">' +
        '<span class="kid-avatar-lg">' + kid.initial + '</span>' +
        '<span><strong>' + badgeHTML(id) + '<span>' + esc(kid.name) + ' 관원님</span></strong><small>' + esc(kidSubline(id)) + (kid.classTime ? ' · ' + esc(kid.classTime) : '') + '</small></span>' +
      '</div>' +
      '<div class="combat-strip">' + combatStripHTML(id) + '</div>' +
      '<div class="status-hero ' + att.status + '">' +
        '<span class="status-icon">' + sIcon + '</span>' +
        '<div><div class="s-title">' + sTitle + '</div><div class="s-sub">' + sSub + '</div></div>' +
        '<div class="s-time"><strong>' + sTimeVal + '</strong><small>' + sTimeLabel + '</small></div>' +
      '</div>' +
      '<div class="adult-stats">' +
        '<div><strong>' + stats.monthPresent + '<span>회</span></strong><small>이번 달 수련</small></div>' +
        '<div><strong>' + esc(curRank) + '</strong><small>현재 급수·단수</small></div>' +
        '<div class="is-goal"><strong>' + esc(goalRank) + '</strong><small>다음 목표</small></div>' +
      '</div>' +
      '<div class="today-foot">' +
        '<span><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5.5" width="16" height="15" rx="3"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/></svg>' + (kid.classTime ? '오늘 수련 <b>성인부 ' + esc(kid.classTime) + '</b>' : '오늘 수련 <b>성인부</b>') + '</span>' +
        '<span>진성검도관 · 매곡동</span>' +
      '</div>';
    $('#todayCard').innerHTML = html;
  }

  /* =============== 홈: 성인부 다음 승단·승급 심사 카드 =============== */
  function findNextExam() {
    var todayIso = isoDate(todayDate());
    var found = (EVENTS || []).filter(function (ev) {
      if (!ev || !ev.date || evEnd(ev) < todayIso) return false;
      if (ev.type === 'exam') return true;
      return /승급|승단|심사/.test(ev.title || '');
    }).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    return found[0] || null;
  }
  function goExamSchedule(iso) {
    ui.schedView = 'month';
    ui.schedMonth = iso.slice(0, 7);
    ui.schedSelected = iso;
    switchTab('schedule');
    setTimeout(function () {
      var el = document.getElementById('schedDayDetail');
      if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  }
  function renderAdultExamCard() {
    var box = $('#adultExamCard');
    if (!box) return;
    var id = state.activeKid;
    if (!kidIsAdult(id)) { box.hidden = true; box.innerHTML = ''; box.onclick = null; box.onkeydown = null; return; }
    box.hidden = false;
    var curRank = rankOf(id);
    var goalRank = nextRank(curRank);
    var ev = findNextExam();
    if (!ev) {
      box.className = 'card exam-card is-empty';
      box.removeAttribute('role'); box.removeAttribute('tabindex');
      box.onclick = null; box.onkeydown = null;
      box.innerHTML =
        '<div class="exam-head"><span class="exam-eyebrow">NEXT EXAM</span><span class="exam-dday is-none">예정 없음</span></div>' +
        '<h3 class="exam-title">예정된 승단·승급 심사 일정이 없습니다</h3>' +
        '<p class="exam-meta">새 심사 일정이 등록되면 여기에 바로 표시됩니다.</p>';
      return;
    }
    var dateLabel = evIsRange(ev)
      ? evLongRangeText(ev)
      : (function () { var d = parseISO(ev.date); return d.getFullYear() + '년 ' + (d.getMonth() + 1) + '월 ' + d.getDate() + '일 (' + WEEK[d.getDay()] + ')'; })();
    box.className = 'card exam-card';
    box.setAttribute('role', 'button');
    box.setAttribute('tabindex', '0');
    box.setAttribute('aria-label', '다음 승단·승급 심사 일정 보기');
    box.innerHTML =
      '<div class="exam-head">' +
        '<span class="exam-eyebrow">다음 승단·승급 심사</span>' +
        '<span class="exam-dday">' + esc(evDday(ev)) + '</span>' +
      '</div>' +
      '<h3 class="exam-title">' + esc(ev.title) + '</h3>' +
      '<p class="exam-meta">' + dateLabel + (ev.time ? ' · ' + esc(ev.time) : '') + (ev.place ? ' · ' + esc(ev.place) : '') + '</p>' +
      '<div class="exam-rank">' +
        '<span class="exam-rank-item"><small>현재</small><strong>' + esc(curRank) + '</strong></span>' +
        '<span class="exam-rank-arrow" aria-hidden="true">→</span>' +
        '<span class="exam-rank-item is-goal"><small>다음 목표</small><strong>' + esc(goalRank) + '</strong></span>' +
        '<span class="exam-go">일정안내 보기 ›</span>' +
      '</div>';
    box.onclick = function () { goExamSchedule(ev.date); };
    box.onkeydown = function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goExamSchedule(ev.date); }
    };
  }

  /* =============== 홈: 초등부 차량 탑승 체크 · 실시간 차량 위치 =============== */
  function shuttleAgo(ts) {
    if (!ts) return '방금 업데이트';
    var t = Date.parse(ts);
    if (isNaN(t)) return '방금 업데이트';
    var sec = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (sec < 15) return '방금 업데이트';
    if (sec < 60) return sec + '초 전 업데이트';
    if (sec < 3600) return Math.floor(sec / 60) + '분 전 업데이트';
    if (sec < 86400) return Math.floor(sec / 3600) + '시간 전 업데이트';
    return Math.floor(sec / 86400) + '일 전 업데이트';
  }
  function shuttleBoardingOf(kidId) {
    var st = shuttleStatus[kidId];
    if (st && st.ride_date === kstTodayIso() && SHUTTLE_LABELS[st.boarding]) return st.boarding;
    var kid = KIDS[kidId];
    var days = normalizeShuttleDays(kid && kid.shuttleDays);
    return days.indexOf(kstWeekday()) >= 0 ? 'ride' : 'off';
  }
  function hhmmToMin(s) {
    var m = /^([0-9]{1,2}):([0-9]{2})$/.exec(String(s || '').trim());
    if (!m) return null;
    var h = Number(m[1]), mi = Number(m[2]);
    if (h > 23 || mi > 59) return null;
    return h * 60 + mi;
  }
  function minToHHMM(mins) {
    mins = ((Math.round(mins) % 1440) + 1440) % 1440;
    return pad(Math.floor(mins / 60)) + ':' + pad(mins % 60);
  }
  function haversineKm(lat1, lng1, lat2, lng2) {
    var R = 6371;
    var toRad = function (d) { return d * Math.PI / 180; };
    var dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  function routeCoord(route) {
    var r = String(route || '').trim();
    if (!r) return null;
    if (SHUTTLE_ROUTE_COORDS[r]) return SHUTTLE_ROUTE_COORDS[r];
    if (r.indexOf('예술고') >= 0 || r.indexOf('힐스테이트') >= 0) return SHUTTLE_ROUTE_COORDS['예술고 앞 힐스테이트'];
    if (r.indexOf('일곡') >= 0) return SHUTTLE_ROUTE_COORDS['일곡동'];
    if (r.indexOf('용봉') >= 0) return SHUTTLE_ROUTE_COORDS['용봉동'];
    if (r.indexOf('매곡') >= 0) return SHUTTLE_ROUTE_COORDS['매곡동'];
    return null;
  }
  // 주소·장소 → 좌표 (Supabase Edge Function geocode: Kakao Local 우선 · Nominatim fallback)
  function geocodeAddress(stop, hint) {
    var s = String(stop || '').replace(/\s+/g, ' ').trim();
    if (s.length < 2) return Promise.resolve(null);
    var key = s + '|' + String(hint || '').trim();
    if (Object.prototype.hasOwnProperty.call(SHUTTLE_GEO_ADDR, key)) return Promise.resolve(SHUTTLE_GEO_ADDR[key]);
    var cfg = window.JINSEONG_SUPABASE || {};
    var base = cfg.functionsUrl || (cfg.url ? cfg.url + '/functions/v1' : '');
    function viaEdge() {
      if (!base || typeof fetch !== 'function') return Promise.reject(new Error('no edge'));
      return fetch(base + '/geocode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': cfg.anonKey || '', 'Authorization': 'Bearer ' + (cfg.anonKey || '') },
        body: JSON.stringify({ query: s, hint: String(hint || '').trim() })
      }).then(function (r) {
        if (!r.ok) throw new Error('geocode ' + r.status);
        return r.json();
      }).then(function (j) {
        if (!j || !j.ok) return null;
        var lat = Number(j.lat), lng = Number(j.lng);
        if (isNaN(lat) || isNaN(lng)) return null;
        return { lat: lat, lng: lng, label: j.label || s, address: j.address || '', source: j.source || 'kakao' };
      });
    }
    function viaOsm() {
      if (typeof fetch !== 'function') return Promise.resolve(null);
      var q = [s, String(hint || '').trim(), '광주광역시'].filter(Boolean).join(' ');
      var url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=kr&accept-language=ko&q=' + encodeURIComponent(q);
      var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var timer = ctl ? setTimeout(function () { try { ctl.abort(); } catch (e) { /* noop */ } }, 6000) : null;
      return fetch(url, ctl ? { signal: ctl.signal } : {}).then(function (r) {
        if (timer) clearTimeout(timer);
        if (!r.ok) throw new Error('geocode ' + r.status);
        return r.json();
      }).then(function (arr) {
        if (Array.isArray(arr) && arr.length) {
          var lat = Number(arr[0].lat), lng = Number(arr[0].lon);
          if (!isNaN(lat) && !isNaN(lng) && lat >= 35.05 && lat <= 35.30 && lng >= 126.75 && lng <= 127.10) {
            return { lat: lat, lng: lng, label: arr[0].name || String(arr[0].display_name || '').split(',')[0] || s, address: arr[0].display_name || '', source: 'osm' };
          }
        }
        return null;
      }).catch(function () { if (timer) clearTimeout(timer); return null; });
    }
    return viaEdge().then(function (hit) { return hit || viaOsm(); }).catch(function () { return viaOsm(); }).then(function (hit) {
      SHUTTLE_GEO_ADDR[key] = hit;
      return hit;
    });
  }
  // 탑승 장소 → 좌표 (오늘 코스 자동 계산용 · geocodeAddress 사용 · 실패 시 null)
  function geocodeStop(route, stop) {
    var s = String(stop || '').trim();
    if (!s) return Promise.resolve({ hit: null, requested: false });
    var key = String(route || '').trim() + '|' + s;
    if (Object.prototype.hasOwnProperty.call(SHUTTLE_GEO, key)) return Promise.resolve({ hit: SHUTTLE_GEO[key], requested: false });
    return geocodeAddress(s, String(route || '').trim()).then(function (hit) {
      var res = hit ? { lat: hit.lat, lng: hit.lng } : null;
      SHUTTLE_GEO[key] = res;
      return { hit: res, requested: true, label: hit ? hit.label : '' };
    });
  }
  // 오늘만(임시) 승인된 수업 시간을 홈 화면 표시값에 반영 (원래 class_time 은 그대로 보관)
  function applyTempClassTimes() {
    var today = kstTodayIso();
    var changed = false;
    (myChildren || []).forEach(function (c) {
      var kid = KIDS[c.id];
      if (!kid) return;
      var st = shuttleStatus[c.id];
      var temp = (st && st.ride_date === today && st.temp_class_time) ? st.temp_class_time : '';
      if (temp) {
        if (kid.baseClassTime == null) kid.baseClassTime = c.classTime || '';
        if (kid.classTime !== temp) { kid.classTime = temp; changed = true; }
        kid.tempClassTime = true;
      } else if (kid.tempClassTime) {
        if (kid.classTime !== kid.baseClassTime) { kid.classTime = kid.baseClassTime || c.classTime || ''; changed = true; }
        kid.tempClassTime = false;
      }
    });
    if (changed && ui.tab === 'home') renderHome();
  }
  function loadShuttleStatus() {
    if (!sb || !realMode || !myChildren.length) { shuttleStatus = {}; shuttleOutStatus = {}; return Promise.resolve(); }
    var ids = myChildren.map(function (c) { return c.id; });
    var pinMode = !authSession && !!PIN_SESSION;
    return rpcCall('get_shuttle_status', {
      p_student_ids: ids,
      p_ride_date: kstTodayIso(),
      p_pin_name: pinMode ? PIN_SESSION.name : null,
      p_pin: pinMode ? PIN_SESSION.pin : null
    }).then(function (rows) {
      var next = {};
      var nextOut = {};
      (rows || []).forEach(function (r) {
        if (r && r.direction === 'out') nextOut[r.student_id] = r;
        else next[r.student_id] = r;
      });
      shuttleStatus = next;
      shuttleOutStatus = nextOut;
      applyTempClassTimes();
      renderShuttleCard();
      loadShuttleRequests();
    }).catch(function () { /* noop */ });
  }
  function loadShuttleRequests() {
    if (!sb || !realMode || !myChildren.length) { shuttleRequests = []; return Promise.resolve(); }
    var ids = myChildren.map(function (c) { return c.id; });
    var pinMode = !authSession && !!PIN_SESSION;
    return rpcCall('my_shuttle_requests', {
      p_student_ids: ids,
      p_pin_name: pinMode ? PIN_SESSION.name : null,
      p_pin: pinMode ? PIN_SESSION.pin : null
    }).then(function (rows) {
      shuttleRequests = Array.isArray(rows) ? rows : [];
      updateShuttleReqUI();
    }).catch(function () { /* noop */ });
  }
  function shuttleReqSummary(r) {
    var parts = [];
    if (r.req_type === 'stop' || r.req_type === 'both') {
      var to = [r.new_route, r.new_stop].filter(Boolean).join(' · ');
      parts.push('🚏 탑승 위치 ' + (to || '변경'));
    }
    if (r.req_type === 'time' || r.req_type === 'both') parts.push('🕐 수업 시간 ' + (r.new_class_time || ''));
    return parts.join(' / ');
  }
  function updateShuttleReqUI() {
    var card = $('#shuttleCard');
    if (!card) return;
    var list = $('#shReqList', card);
    if (!list) return;
    var kidId = state.activeKid;
    var mine = (shuttleRequests || []).filter(function (r) { return r.student_id === kidId; });
    if (!mine.length) {
      list.innerHTML = '<p class="sh-req-empty">아직 변경 신청 내역이 없어요.</p>';
      return;
    }
    list.innerHTML = '<div class="sh-req-list-head">최근 변경 신청</div>' + mine.slice(0, 5).map(function (r) {
      var st = SHUTTLE_REQ_STATUS[r.status] || r.status;
      var when = '';
      if (r.created_at) { var d = new Date(r.created_at); if (!isNaN(d.getTime())) when = (d.getMonth() + 1) + '.' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
      return '<div class="sh-req-item is-' + esc(r.status) + '">' +
        '<div class="sh-req-item-main"><strong>' + esc(shuttleReqSummary(r)) + '</strong>' +
          '<small>' + (r.is_permanent ? '고정 변경' : '오늘만 임시') + (when ? ' · ' + when : '') + (r.reason ? ' · ' + esc(r.reason) : '') + '</small></div>' +
        '<span class="sh-req-status ' + esc(r.status) + '">' + esc(st) + '</span>' +
      '</div>';
    }).join('');
  }
  function syncShuttleReqTypeUI(form) {
    if (!form) return;
    var checked = form.querySelector('input[name="shReqType"]:checked');
    var t = checked ? checked.value : 'stop';
    var stopWrap = form.querySelector('.sh-req-stop-fields');
    var timeWrap = form.querySelector('.sh-req-time-wrap');
    if (stopWrap) stopWrap.hidden = !(t === 'stop' || t === 'both');
    if (timeWrap) timeWrap.hidden = !(t === 'time' || t === 'both');
  }
  function submitShuttleChange(kidId, form) {
    if (!form || !realMode) return;
    var typeEl = form.querySelector('input[name="shReqType"]:checked');
    var type = typeEl ? typeEl.value : 'stop';
    var routeEl = form.querySelector('#shReqRoute');
    var stopEl = form.querySelector('#shReqStop');
    var timeEl = form.querySelector('#shReqTime');
    var reasonEl = form.querySelector('#shReqReason');
    var permEl = form.querySelector('input[name="shReqPerm"]:checked');
    var route = routeEl ? String(routeEl.value || '').trim() : '';
    var stop = stopEl ? String(stopEl.value || '').trim() : '';
    var timeVal = timeEl ? timeEl.value : '';
    var reason = reasonEl ? String(reasonEl.value || '').trim() : '';
    var isPermanent = !!(permEl && permEl.value === '1');
    var isStop = (type === 'stop' || type === 'both');
    var isTime = (type === 'time' || type === 'both');
    if (isStop && !route && !stop) { showToast('희망 권역이나 탑승 장소를 입력해 주세요'); return; }
    if (isTime && !timeVal) { showToast('희망 수업 시간을 선택해 주세요'); return; }
    var btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    var pinMode = !authSession && !!PIN_SESSION;
    var geoP = (isStop && stop) ? geocodeStop(route, stop) : Promise.resolve({ hit: null });
    geoP.then(function (g) {
      return rpcCall('request_shuttle_change', {
        p_student_id: kidId,
        p_req_type: type,
        p_new_route: isStop ? (route || null) : null,
        p_new_stop: isStop ? (stop || null) : null,
        p_new_class_time: isTime ? timeVal : null,
        p_reason: reason || null,
        p_pin_name: pinMode ? PIN_SESSION.name : null,
        p_pin: pinMode ? PIN_SESSION.pin : null,
        p_stop_lat: (g && g.hit) ? g.hit.lat : null,
        p_stop_lng: (g && g.hit) ? g.hit.lng : null,
        p_is_permanent: isPermanent
      });
    }).then(function () {
      showToast('변경 신청을 보냈어요 · 관장님 승인을 기다립니다');
      if (reasonEl) reasonEl.value = '';
      form.hidden = true;
      var tg = $('#shReqToggle');
      if (tg) tg.setAttribute('aria-expanded', 'false');
      return loadShuttleRequests();
    }).catch(function (e) {
      showToast('신청을 보내지 못했습니다: ' + ((e && e.message) || e));
    }).then(function () { if (btn) btn.disabled = false; });
  }
  function setShuttleBoarding(kidId, boarding) {
    if (!realMode || (boarding !== 'ride' && boarding !== 'pickup')) return;
    var card = $('#shuttleCard');
    var btns = card ? $all('.sh-toggle button', card) : [];
    btns.forEach(function (b) { b.disabled = true; });
    var pinMode = !authSession && !!PIN_SESSION;
    rpcCall('set_shuttle_status', {
      p_student_id: kidId,
      p_ride_date: kstTodayIso(),
      p_boarding: boarding,
      p_note: null,
      p_pin_name: pinMode ? PIN_SESSION.name : null,
      p_pin: pinMode ? PIN_SESSION.pin : null
    }).then(function (row) {
      if (row) shuttleStatus[kidId] = row;
      renderShuttleCard();
      var nm = (KIDS[kidId] && KIDS[kidId].name) || '관원';
      showToast(nm + ' · 오늘 ' + SHUTTLE_LABELS[boarding] + '으로 바꿨습니다');
    }).catch(function (e) {
      btns.forEach(function (b) { b.disabled = false; });
      renderShuttleCard();
      showToast('차량 설정을 바꾸지 못했습니다: ' + ((e && e.message) || e));
    });
  }
  function loadShuttleLive() {
    if (!sb || !realMode || !myChildren.length) return Promise.resolve();
    var pinMode = !authSession && !!PIN_SESSION;
    SHUTTLE_LIVE.lastFetch = Date.now();
    return rpcCall('get_shuttle_live', {
      p_pin_name: pinMode ? PIN_SESSION.name : null,
      p_pin: pinMode ? PIN_SESSION.pin : null
    }).then(function (data) {
      SHUTTLE_LIVE.data = data || null;
      updateShuttleLiveUI();
    }).catch(function () { /* noop */ });
  }
  function shuttleLiveTick() {
    if (!sb || !realMode || !myChildren.length) return;
    var card = $('#shuttleCard');
    if (!card || card.hidden || document.hidden) return;
    loadShuttleLive();
    SHUTTLE_LIVE.ticks++;
    if (SHUTTLE_LIVE.ticks % 3 === 0) loadShuttleStatus();
  }
  function startShuttleLivePolling() {
    if (SHUTTLE_LIVE.timer) return;
    SHUTTLE_LIVE.timer = setInterval(shuttleLiveTick, 10000);
  }
  function destroyShuttleMap() {
    if (SHUTTLE_LIVE.map) {
      try { SHUTTLE_LIVE.map.remove(); } catch (e) { /* noop */ }
    }
    SHUTTLE_LIVE.map = null;
    SHUTTLE_LIVE.dojoMarker = null;
    SHUTTLE_LIVE.carMarker = null;
    SHUTTLE_LIVE.pickupMarker = null;
    SHUTTLE_LIVE.pickupPoint = null;
    SHUTTLE_LIVE.pickupKey = '';
    SHUTTLE_LIVE.fitKey = '';
  }
  // 내 아이 픽업 위치 (오늘 임시 정류장 좌표 → 고정 픽업 좌표 shuttle_lat/lng)
  function kidPickupPoint(kidId) {
    var kid = KIDS[kidId];
    if (!kid) return null;
    var st = shuttleStatus[kidId];
    var today = kstTodayIso();
    var row = (st && st.ride_date === today) ? st : null;
    if (row && row.temp_stop && row.temp_stop_lat != null && row.temp_stop_lng != null) {
      return { lat: Number(row.temp_stop_lat), lng: Number(row.temp_stop_lng), label: row.temp_stop || kid.shuttleStop || '픽업 장소', time: kid.shuttleTime || '' };
    }
    if (kid.shuttleLat != null && kid.shuttleLng != null && !isNaN(Number(kid.shuttleLat)) && !isNaN(Number(kid.shuttleLng))) {
      return { lat: Number(kid.shuttleLat), lng: Number(kid.shuttleLng), label: kid.shuttleStop || '픽업 장소', time: kid.shuttleTime || '' };
    }
    return null;
  }
  function updatePickupMarker() {
    var map = SHUTTLE_LIVE.map;
    if (!map || !window.L) return;
    var p = kidPickupPoint(state.activeKid);
    if (!p) {
      if (SHUTTLE_LIVE.pickupMarker) { try { map.removeLayer(SHUTTLE_LIVE.pickupMarker); } catch (e) { /* noop */ } }
      SHUTTLE_LIVE.pickupMarker = null;
      SHUTTLE_LIVE.pickupPoint = null;
      SHUTTLE_LIVE.pickupKey = '';
      return;
    }
    var key = p.lat.toFixed(5) + ',' + p.lng.toFixed(5) + '|' + p.label + '|' + p.time;
    if (!SHUTTLE_LIVE.pickupMarker) {
      SHUTTLE_LIVE.pickupMarker = window.L.marker([p.lat, p.lng], {
        icon: window.L.divIcon({ className: 'sh-marker', html: '<div class="sh-pin sh-pin--pickup">📍</div>', iconSize: [32, 32], iconAnchor: [16, 28] }),
        interactive: false, keyboard: false
      }).addTo(map);
    } else {
      SHUTTLE_LIVE.pickupMarker.setLatLng([p.lat, p.lng]);
    }
    if (SHUTTLE_LIVE.pickupKey !== key) {
      SHUTTLE_LIVE.pickupMarker.unbindTooltip();
      SHUTTLE_LIVE.pickupMarker.bindTooltip(esc('📍 ' + p.label + (p.time ? ' · 고정 ' + p.time : '')), { permanent: true, direction: 'top', offset: [0, -26], className: 'sh-pickup-tip' });
    }
    SHUTTLE_LIVE.pickupKey = key;
    SHUTTLE_LIVE.pickupPoint = p;
  }
  function initShuttleMap() {
    var el = document.getElementById('shuttleMap');
    if (!el) return;
    if (!window.L || !window.L.map) {
      el.classList.add('is-nomap');
      el.textContent = '지도 라이브러리를 불러오지 못했어요. 잠시 뒤 새로고침해 주세요.';
      return;
    }
    if (SHUTTLE_LIVE.map && SHUTTLE_LIVE.map.getContainer() !== el) destroyShuttleMap();
    if (SHUTTLE_LIVE.map) { try { SHUTTLE_LIVE.map.invalidateSize(); } catch (e) { /* noop */ } return; }
    el.classList.remove('is-nomap');
    el.innerHTML = '';
    var map = window.L.map(el, { zoomControl: false, attributionControl: true, scrollWheelZoom: false, dragging: true });
    map.setView([DOJO_LAT, DOJO_LNG], 15);
    window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; OpenStreetMap contributors'
    }).addTo(map);
    SHUTTLE_LIVE.map = map;
    SHUTTLE_LIVE.dojoMarker = window.L.marker([DOJO_LAT, DOJO_LNG], {
      icon: window.L.divIcon({ className: 'sh-marker', html: '<div class="sh-pin sh-pin--dojo">珍</div>', iconSize: [34, 34], iconAnchor: [17, 17] }),
      interactive: false, keyboard: false
    }).addTo(map);
    SHUTTLE_LIVE.carMarker = null;
    SHUTTLE_LIVE.pickupMarker = null;
    SHUTTLE_LIVE.pickupPoint = null;
    SHUTTLE_LIVE.pickupKey = '';
    SHUTTLE_LIVE.fitKey = '';
    setTimeout(function () { try { if (SHUTTLE_LIVE.map) SHUTTLE_LIVE.map.invalidateSize(); } catch (e) { /* noop */ } }, 120);
  }
  function updateShuttleLiveUI() {
    var card = $('#shuttleCard');
    if (!card || card.hidden) return;
    var badge = $('.sh-live-badge', card);
    var note = $('.sh-map-note', card);
    var d = SHUTTLE_LIVE.data;
    var running = !!(d && d.is_running);
    var hasPos = running && d.lat != null && d.lng != null;
    updatePickupMarker();
    var pp = SHUTTLE_LIVE.pickupPoint;
    if (badge) {
      badge.classList.toggle('on', running);
      badge.textContent = running ? ('운행 중 · ' + shuttleAgo(d.updated_at)) : '운행 중 아님';
    }
    if (note) {
      note.classList.toggle('is-on', running);
      if (running) {
        note.textContent = hasPos
          ? ('🚌 차량 운행 중 · ' + shuttleAgo(d.updated_at) + (d.route_label ? ' · ' + d.route_label : ''))
          : '🚌 차량 운행 중 · 위치를 확인하고 있어요';
      } else {
        note.textContent = '지금은 차량 운행 중이 아니에요' + (pp ? (' · 📍 ' + pp.label + ' 픽업 위치를 보여드려요') : '');
      }
    }
    var map = SHUTTLE_LIVE.map;
    if (!map || !window.L) return;
    if (hasPos) {
      var lat = Number(d.lat), lng = Number(d.lng);
      if (isNaN(lat) || isNaN(lng)) return;
      var ll = [lat, lng];
      if (!SHUTTLE_LIVE.carMarker) {
        SHUTTLE_LIVE.carMarker = window.L.marker(ll, {
          icon: window.L.divIcon({ className: 'sh-marker', html: '<div class="sh-pin sh-pin--car">🚌</div>', iconSize: [34, 34], iconAnchor: [17, 17] }),
          interactive: false, keyboard: false
        }).addTo(map);
      } else {
        SHUTTLE_LIVE.carMarker.setLatLng(ll);
      }
      var key = lat.toFixed(5) + ',' + lng.toFixed(5);
      if (SHUTTLE_LIVE.fitKey !== key) {
        SHUTTLE_LIVE.fitKey = key;
        map.fitBounds([[Math.min(DOJO_LAT, lat), Math.min(DOJO_LNG, lng)], [Math.max(DOJO_LAT, lat), Math.max(DOJO_LNG, lng)]], { padding: [42, 42], maxZoom: 17, animate: false });
      }
    } else {
      if (SHUTTLE_LIVE.carMarker) {
        try { map.removeLayer(SHUTTLE_LIVE.carMarker); } catch (e) { /* noop */ }
        SHUTTLE_LIVE.carMarker = null;
      }
      // 운행 중이 아니면 내 아이 픽업 위치 중심으로 (없으면 도장)
      var viewKey = pp ? ('pickup:' + pp.lat.toFixed(5) + ',' + pp.lng.toFixed(5)) : 'dojo';
      if (SHUTTLE_LIVE.fitKey !== viewKey) {
        SHUTTLE_LIVE.fitKey = viewKey;
        if (pp) map.setView([pp.lat, pp.lng], 16, { animate: false });
        else map.setView([DOJO_LAT, DOJO_LNG], 15, { animate: false });
      }
    }
  }
  function renderShuttleCard() {
    var card = $('#shuttleCard');
    if (!card) return;
    var kidId = state.activeKid;
    var kid = KIDS[kidId];
    var show = !!(realMode && kid && kid.shuttleUse);
    if (!show) {
      if (!card.hidden || card.innerHTML) {
        card.hidden = true;
        card.innerHTML = '';
        card.removeAttribute('data-built');
        destroyShuttleMap();
      }
      return;
    }
    card.hidden = false;
    if (card.getAttribute('data-built') !== kidId) {
      destroyShuttleMap();
      card.setAttribute('data-built', kidId);
      card.innerHTML =
        '<div class="sh-head">' +
          '<div>' +
            '<span class="sh-eyebrow">SHUTTLE</span>' +
            '<h2>🚌 오늘 도장 차량</h2>' +
            '<p class="sh-route"></p>' +
            '<p class="sh-fixed-time" hidden></p>' +
            '<p class="sh-dayoff" hidden></p>' +
            '<p class="sh-course" hidden></p>' +
            '<p class="sh-temp-time" hidden></p>' +
          '</div>' +
          '<span class="sh-badge">차량 탑승</span>' +
        '</div>' +
        '<div class="sh-toggle" role="group" aria-label="오늘 등원 방법">' +
          '<button type="button" data-shuttle="ride">🚌 차량 탑승</button>' +
          '<button type="button" data-shuttle="pickup">🚶 직접 등하원</button>' +
        '</div>' +
        '<p class="sh-hint">오늘 등원 방법을 골라 주세요. 바꾼 내용은 관장님 차량 명단에 바로 반영됩니다.</p>' +
        '<div class="sh-req-head">' +
          '<button type="button" class="sh-req-toggle" id="shReqToggle" aria-expanded="false" aria-controls="shReqForm">✏️ 탑승 위치 · 시간 변경 신청</button>' +
        '</div>' +
        '<form class="sh-req-form" id="shReqForm" hidden novalidate>' +
          '<div class="sh-req-types" role="radiogroup" aria-label="변경 종류">' +
            '<label><input type="radio" name="shReqType" value="stop" checked><span>🚏 탑승 위치</span></label>' +
            '<label><input type="radio" name="shReqType" value="time"><span>🕐 수업 시간</span></label>' +
            '<label><input type="radio" name="shReqType" value="both"><span>🚏🕐 둘 다</span></label>' +
          '</div>' +
          '<div class="sh-req-stop-fields">' +
            '<label class="sh-req-field"><span>희망 권역</span><select id="shReqRoute" aria-label="희망 차량 권역">' + shuttleRouteOptions(kid.shuttleRoute || '') + '</select></label>' +
            '<label class="sh-req-field"><span>탑승 장소</span><input type="text" id="shReqStop" maxlength="60" placeholder="예) ○○아파트 정문" autocomplete="off"></label>' +
          '</div>' +
          '<div class="sh-req-time-wrap" hidden>' +
            '<label class="sh-req-field"><span>희망 수업 시간</span><select id="shReqTime" aria-label="희망 수업 시간">' +
              '<option value="">선택해 주세요</option>' +
              SHUTTLE_CLASS_TIMES.map(function (t) { return '<option value="' + esc(t.value) + '">' + esc(t.label) + '</option>'; }).join('') +
            '</select></label>' +
          '</div>' +
          '<label class="sh-req-field"><span>메모 <em>선택</em></span><input type="text" id="shReqReason" maxlength="120" placeholder="예) 오늘만 늦게 등원해요" autocomplete="off"></label>' +
          '<div class="sh-req-perm" role="radiogroup" aria-label="변경 기간">' +
            '<label><input type="radio" name="shReqPerm" value="0" checked><span>오늘만 임시 변경</span></label>' +
            '<label><input type="radio" name="shReqPerm" value="1"><span>고정 변경</span></label>' +
          '</div>' +
          '<p class="sh-req-note">‘오늘만’은 오늘 차량·수업 시간에만 반영되고, ‘고정 변경’은 승인 후 기본 정보로 저장됩니다.</p>' +
          '<button type="submit" class="btn btn-navy btn-block">변경 신청 보내기</button>' +
        '</form>' +
        '<div class="sh-req-list" id="shReqList"></div>' +
        '<div class="sh-live-head"><strong>📍 실시간 차량 위치</strong><span class="sh-live-badge">운행 중 아님</span></div>' +
        '<div class="sh-map" id="shuttleMap" aria-label="실시간 차량 위치 지도"></div>' +
        '<p class="sh-map-note">지금은 차량 운행 중이 아니에요</p>';
      $all('.sh-toggle button', card).forEach(function (b) {
        b.addEventListener('click', function () {
          var cur = shuttleBoardingOf(kidId);
          var want = b.getAttribute('data-shuttle');
          if (cur === want && shuttleStatus[kidId]) { showToast('오늘은 이미 ' + SHUTTLE_LABELS[want] + '으로 설정되어 있어요'); return; }
          setShuttleBoarding(kidId, want);
        });
      });
      var rform = $('#shReqForm', card);
      var rtg = $('#shReqToggle', card);
      if (rform) {
        $all('input[name="shReqType"]', rform).forEach(function (r) {
          r.addEventListener('change', function () { syncShuttleReqTypeUI(rform); });
        });
        rform.addEventListener('submit', function (e) { e.preventDefault(); submitShuttleChange(kidId, rform); });
        syncShuttleReqTypeUI(rform);
      }
      if (rtg && rform) {
        rtg.addEventListener('click', function () {
          rform.hidden = !rform.hidden;
          rtg.setAttribute('aria-expanded', rform.hidden ? 'false' : 'true');
          if (!rform.hidden) {
            var k = KIDS[kidId] || {};
            var rSel = $('#shReqRoute', rform);
            var sInp = $('#shReqStop', rform);
            var tSel = $('#shReqTime', rform);
            if (rSel && !rSel.value) rSel.value = k.shuttleRoute || '';
            if (sInp && !sInp.value) sInp.value = k.shuttleStop || '';
            if (tSel && !tSel.value) tSel.value = k.baseClassTime || k.classTime || '';
            syncShuttleReqTypeUI(rform);
            if (sInp) { try { sInp.focus(); } catch (e) { /* noop */ } }
          }
        });
      }
    }
    var st = shuttleStatus[kidId];
    var today = kstTodayIso();
    var todayRow = (st && st.ride_date === today) ? st : null;
    var route = (todayRow && todayRow.temp_route) ? todayRow.temp_route : (kid.shuttleRoute || '권역 미지정');
    var stop = (todayRow && todayRow.temp_stop) ? todayRow.temp_stop : (kid.shuttleStop || '');
    var tempChanged = !!(todayRow && (todayRow.temp_route || todayRow.temp_stop));
    var routeEl = $('.sh-route', card);
    if (routeEl) routeEl.textContent = '🚏 ' + route + (stop ? ' · ' + stop : '') + (tempChanged ? ' (오늘만)' : '');
    var kidDays = normalizeShuttleDays(kid.shuttleDays);
    var todayInDays = kidDays.indexOf(kstWeekday()) >= 0;
    var daysTxt = shuttleDaysText(kidDays);
    var fixedTimeEl = $('.sh-fixed-time', card);
    if (fixedTimeEl) {
      fixedTimeEl.hidden = false;
      fixedTimeEl.textContent = '🕐 고정 탑승 ' + daysTxt + (kid.shuttleTime ? ' ' + kid.shuttleTime : '');
    }
    var boarding = shuttleBoardingOf(kidId);
    var dayoffEl = $('.sh-dayoff', card);
    if (dayoffEl) {
      var explicitRideToday = !!(todayRow && todayRow.boarding === 'ride');
      if (!todayInDays && explicitRideToday) {
        dayoffEl.hidden = false;
        dayoffEl.textContent = '📅 오늘만 차량 탑승으로 설정했어요 · 고정 요일 ' + daysTxt;
      } else if (!todayInDays) {
        dayoffEl.hidden = false;
        dayoffEl.textContent = '📅 오늘은 고정 차량 요일이 아니에요 · 오늘만 타려면 아래 ‘🚌 차량 탑승’ 버튼을 눌러 주세요';
      } else {
        dayoffEl.hidden = true;
        dayoffEl.textContent = '';
      }
    }
    var badge = $('.sh-badge', card);
    if (badge) {
      badge.textContent = boarding === 'ride' ? '🚌 차량 탑승' : (boarding === 'pickup' ? '🚶 직접 등하원' : '📅 오늘 차량 없음');
      badge.classList.toggle('pickup', boarding === 'pickup');
    }
    var courseEl = $('.sh-course', card);
    if (courseEl) {
      var inEta = (boarding === 'ride' && todayRow && todayRow.stop_order != null && todayRow.eta_time)
        ? ('🚌 등원 예정 ' + todayRow.eta_time + (todayRow.stop_order != null ? ' (' + todayRow.stop_order + '번째 정류장)' : '')) : '';
      var outSt = shuttleOutStatus[kidId];
      var outRow = (outSt && outSt.ride_date === today) ? outSt : null;
      var outEta = (outRow && outRow.stop_order != null && outRow.eta_time && outRow.boarding !== 'pickup' && outRow.boarding !== 'skip')
        ? ('🏠 하원 예정 ' + outRow.eta_time + (outRow.stop_order != null ? ' (' + outRow.stop_order + '번째 하차)' : '')) : '';
      if (inEta || outEta) {
        courseEl.hidden = false;
        courseEl.innerHTML = [inEta, outEta].filter(Boolean).map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('');
      } else {
        courseEl.hidden = true;
        courseEl.innerHTML = '';
      }
    }
    var tempTimeEl = $('.sh-temp-time', card);
    if (tempTimeEl) {
      if (todayRow && todayRow.temp_class_time) {
        tempTimeEl.hidden = false;
        tempTimeEl.textContent = '🕐 오늘 수업 시간: ' + todayRow.temp_class_time + ' (오늘만)';
      } else {
        tempTimeEl.hidden = true;
        tempTimeEl.textContent = '';
      }
    }
    $all('.sh-toggle button', card).forEach(function (b) {
      var on = b.getAttribute('data-shuttle') === boarding;
      b.classList.toggle('on', on);
      b.classList.toggle('pickup', on && boarding === 'pickup');
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.disabled = false;
    });
    updateShuttleReqUI();
    initShuttleMap();
    updateShuttleLiveUI();
    startShuttleLivePolling();
    if (!SHUTTLE_LIVE.lastFetch || Date.now() - SHUTTLE_LIVE.lastFetch > 5000) loadShuttleLive();
    else updateShuttleLiveUI();
  }

  function renderAttendance() {
    var kid = KIDS[state.activeKid];
    if (!kid) return;
    var att = state.attendance[state.activeKid] || { status: 'none', inTime: null, outTime: null };
    var now = todayDate();
    var y = now.getFullYear(), m = now.getMonth() + 1;
    var days = new Date(y, m, 0).getDate();
    var firstDow = new Date(y, m - 1, 1).getDay();

    $('#attMonthLabel').textContent = y + '년 ' + m + '월';

    // 상태 계산
    var cells = [];
    var cnt = { present: 0, absent: 0, upcoming: 0 };
    for (var d = 1; d <= days; d++) {
      var dt = new Date(y, m - 1, d);
      var dow = dt.getDay();
      var isToday = sameDay(dt, now);
      var isPast = dt < now;
      var isHoliday = (m === 12 && d === 25);
      var st;
      if (realMode) {
        var lg = (dbAttendance[state.activeKid] || {})[y + '-' + pad(m) + '-' + pad(d)];
        if (lg) st = lg.status === 'absent' ? 'absent' : 'present';
        else if (isToday) st = att.status === 'none' ? 'upcoming' : 'present';
        else if (isHoliday || dow === 0) st = 'off';
        else st = isPast ? '' : 'upcoming';
      } else if (isToday) {
        st = att.status === 'none' ? 'upcoming' : 'present';
      } else if (isPast) {
        if (isHoliday || dow === 0) st = 'off';
        else if (kid.absences.indexOf(d) >= 0) st = 'absent';
        else st = 'present';
      } else {
        st = (isHoliday || dow === 0) ? 'off' : 'upcoming';
      }
      cells.push({ d: d, st: st, isToday: isToday, isHoliday: isHoliday, dow: dow });
      if (st === 'present') cnt.present++;
      else if (st === 'absent') cnt.absent++;
      else if (st === 'upcoming') cnt.upcoming++;
    }

    var rated = cnt.present + cnt.absent;
    var rate = rated ? Math.round((cnt.present / rated) * 100) : 0;
    $('#attRate').textContent = rate;
    var C = 2 * Math.PI * 42;
    var ring = $('#attRing');
    ring.style.strokeDasharray = C.toFixed(1);
    ring.style.strokeDashoffset = (C * (1 - rate / 100)).toFixed(1);
    $('#cntPresent').textContent = cnt.present;
    $('#cntAbsent').textContent = cnt.absent;
    $('#cntUpcoming').textContent = cnt.upcoming;

    var html = WEEK.map(function (w, i) {
      return '<span class="cal-dow' + (i === 0 ? ' sun' : i === 6 ? ' sat' : '') + '">' + w + '</span>';
    }).join('');
    for (var e = 0; e < firstDow; e++) html += '<span class="cal-cell empty" aria-hidden="true"></span>';
    cells.forEach(function (c) {
      html += '<button type="button" class="cal-cell ' + c.st + (c.isToday ? ' today' : '') + (c.isHoliday ? ' holiday' : '') + '" data-day="' + c.d + '" aria-label="' + m + '월 ' + c.d + '일 ' + stLabel(c.st) + '">' +
        '<span class="cal-num">' + c.d + '</span>' + (c.st === 'off' && c.isHoliday ? '<span class="cal-sub">휴관</span>' : '') + '</button>';
    });
    var cal = $('#attCalendar');
    cal.innerHTML = html;
    $all('.cal-cell[data-day]', cal).forEach(function (b) {
      b.addEventListener('click', function () {
        var d = Number(b.getAttribute('data-day'));
        showAttDetail(d);
      });
    });

    // 기본 선택: 오늘
    ui.attSelectedDay = now.getDate();
    showAttDetail(ui.attSelectedDay);

    function stLabel(st) { return { present: '출석', absent: '결석', upcoming: '예정', off: '휴관' }[st] || ''; }
  }

  function showAttDetail(day) {
    var kid = KIDS[state.activeKid];
    if (!kid) return;
    var att = state.attendance[state.activeKid] || { status: 'none', inTime: null, outTime: null };
    var now = todayDate();
    var d = parseISO(isoDate(now).slice(0, 8) + pad(day));
    var isToday = sameDay(d, now);
    var dow = d.getDay();
    var isHoliday = d.getMonth() + 1 === 12 && day === 25;
    var text;
    var adult = kidIsAdult(state.activeKid);
    var wIn = adult ? '입관' : '등원';
    var wOut = adult ? '퇴관' : '하원';
    if (isToday) {
      if (att.status === 'in') text = '<b>오늘 출석</b> · ' + att.inTime + ' ' + wIn + ' · 수련 중';
      else if (att.status === 'out') text = '<b>오늘 출석</b> · ' + att.inTime + ' ' + wIn + ' · ' + att.outTime + ' ' + wOut;
      else text = '<b>오늘</b> · ' + (adult ? '아직 출석 전' : '아직 등원 전') + ' (' + kid.classTime + ' 수업)';
    } else if (realMode) {
      var lg = (dbAttendance[state.activeKid] || {})[isoDate(now).slice(0, 8) + pad(day)];
      if (lg) {
        if (lg.status === 'absent') text = '<b>결석</b> · 관장님 확인 완료';
        else text = '<b>출석</b>' + (lg.inTime ? ' · ' + lg.inTime + ' ' + wIn : '') + (lg.outTime ? ' · ' + lg.outTime + ' ' + wOut : '');
      } else if (isHoliday) text = '<b>휴관</b> · 성탄절';
      else if (dow === 0) text = '<b>휴관</b> · 일요일';
      else if (d < now) text = '<b>기록 없음</b> · 출석 기록이 없습니다';
      else text = '<b>수련 예정일</b> · ' + kid.clsName + ' ' + kid.classTime;
    } else if (d < now) {
      if (isHoliday) text = '<b>휴관</b> · 성탄절';
      else if (dow === 0) text = '<b>휴관</b> · 일요일';
      else if (kid.absences.indexOf(day) >= 0) text = '<b>결석</b> · 관장님 확인 완료';
      else text = '<b>출석</b> · 수련 완료';
    } else {
      if (isHoliday) text = '<b>휴관 예정</b> · 성탄절';
      else if (dow === 0) text = '<b>휴관</b> · 일요일';
      else text = '<b>수련 예정일</b> · ' + kid.clsName + ' ' + kid.classTime;
    }
    $('#attDayDetail').innerHTML = (d.getMonth() + 1) + '월 ' + day + '일 (' + WEEK[dow] + ') · ' + text;
    $all('#attCalendar .cal-cell[data-day]').forEach(function (c) {
      c.classList.toggle('selected', Number(c.getAttribute('data-day')) === day);
    });
  }

  /* =============== 일정안내 =============== */
  /* 기간 일정: 시작일(ev.date) ~ 종료일(ev.endDate). 종료일이 없으면 하루 일정. */
  function evEnd(ev) { return (ev && ev.endDate && ev.endDate > ev.date) ? ev.endDate : (ev ? ev.date : ''); }
  function evIsRange(ev) { return !!(ev && ev.endDate && ev.endDate > ev.date); }
  function evCovers(ev, iso) { return !!ev && !!ev.date && ev.date <= iso && iso <= evEnd(ev); }
  function evTodayIso() { return isoDate(todayDate()); }
  function evUpcoming(ev, todayIso) { return !!ev && !!ev.date && evEnd(ev) >= (todayIso || evTodayIso()); }
  function evRangeText(ev, withYear) {
    if (!ev || !ev.date) return '';
    if (!evIsRange(ev)) return dateDot(ev.date);
    var a = parseISO(ev.date), b = parseISO(evEnd(ev));
    var yr = !!withYear;
    function part(d) {
      return (yr ? d.getFullYear() + '.' : '') + (yr ? pad(d.getMonth() + 1) : (d.getMonth() + 1)) + '.' + pad(d.getDate()) + '(' + WEEK[d.getDay()] + ')';
    }
    return part(a) + ' ~ ' + part(b);
  }
  function evLongRangeText(ev) {
    if (!ev || !ev.date) return '';
    if (!evIsRange(ev)) {
      var d0 = parseISO(ev.date);
      return d0.getFullYear() + '.' + pad(d0.getMonth() + 1) + '.' + pad(d0.getDate()) + ' (' + WEEK[d0.getDay()] + ')';
    }
    var a = parseISO(ev.date), b = parseISO(evEnd(ev));
    return a.getFullYear() + '.' + pad(a.getMonth() + 1) + '.' + pad(a.getDate()) + ' (' + WEEK[a.getDay()] + ') ~ ' +
      b.getFullYear() + '.' + pad(b.getMonth() + 1) + '.' + pad(b.getDate()) + ' (' + WEEK[b.getDay()] + ')';
  }
  function evDday(ev) {
    if (!ev || !ev.date) return '';
    var todayIso = evTodayIso();
    if (todayIso < ev.date) return 'D-' + Math.round((parseISO(ev.date) - todayDate()) / 86400000);
    if (todayIso > evEnd(ev)) return '종료';
    if (evIsRange(ev)) return '진행 중';
    return '오늘';
  }
  function eventMonths() {
    var arr = [];
    EVENTS.forEach(function (ev) {
      if (!ev || !ev.date) return;
      var start = ev.date.slice(0, 7), end = evEnd(ev).slice(0, 7);
      var y = Number(start.slice(0, 4)), m = Number(start.slice(5, 7));
      var ey = Number(end.slice(0, 4)), em = Number(end.slice(5, 7));
      var guard = 0;
      while ((y < ey || (y === ey && m <= em)) && guard < 240) {
        var k = y + '-' + pad(m);
        if (arr.indexOf(k) < 0) arr.push(k);
        m++; if (m > 12) { m = 1; y++; }
        guard++;
      }
    });
    return arr.sort();
  }
  function eventsOn(iso) { return EVENTS.filter(function (ev) { return evCovers(ev, iso); }); }
  function dday(iso) {
    var t = todayDate(), e = parseISO(iso);
    var diff = Math.round((e - t) / 86400000);
    if (diff === 0) return '오늘';
    if (diff > 0) return 'D-' + diff;
    return '종료';
  }

  function renderSchedule() {
    var months = eventMonths();
    var nowKey = isoDate(todayDate()).slice(0, 7);
    if (!months.length) months = [nowKey];
    if (!ui.schedMonth || months.indexOf(ui.schedMonth) < 0) {
      ui.schedMonth = months.indexOf(nowKey) >= 0 ? nowKey : months[0];
    }
    var idx = months.indexOf(ui.schedMonth);
    var y = Number(ui.schedMonth.slice(0, 4)), m = Number(ui.schedMonth.slice(5, 7));
    $('#schedMonthLabel').textContent = y + '년 ' + m + '월';
    $('#schedPrev').disabled = idx <= 0;
    $('#schedNext').disabled = idx >= months.length - 1;

    var now = todayDate();
    var days = new Date(y, m, 0).getDate();
    var firstDow = new Date(y, m - 1, 1).getDay();
    var html = WEEK.map(function (w, i) {
      return '<span class="cal-dow' + (i === 0 ? ' sun' : i === 6 ? ' sat' : '') + '">' + w + '</span>';
    }).join('');
    for (var e = 0; e < firstDow; e++) html += '<span class="cal-cell empty"></span>';

    for (var d = 1; d <= days; d++) {
      var iso = y + '-' + pad(m) + '-' + pad(d);
      var evs = eventsOn(iso);
      var dt = parseISO(iso);
      var isToday = sameDay(dt, now);
      var type = evs.length ? evs[0].type : '';
      var cls = 'cal-cell clickable' + (evs.length ? ' has-event ev-' + type : '') + (isToday ? ' today' : '') + (ui.schedSelected === iso ? ' selected' : '');
      var dots = evs.length ? '<span class="cal-events-bar">' + evs.map(function (ev) { return '<i class="ev-dot-' + ev.type + '"></i>'; }).join('') + '</span>' : '';
      html += '<button type="button" class="' + cls + '" data-iso="' + iso + '" aria-label="' + m + '월 ' + d + '일' + (evs.length ? ', ' + esc(evs[0].title) : '') + '">' +
        '<span class="cal-num">' + d + '</span>' + dots + '</button>';
    }
    var cal = $('#schedCalendar');
    cal.innerHTML = html;
    $all('.cal-cell[data-iso]', cal).forEach(function (b) {
      b.addEventListener('click', function () {
        ui.schedSelected = b.getAttribute('data-iso');
        renderSchedule();
      });
    });

    // 선택 날짜 기본값: 이번 달 일정 첫 날 / 오늘
    if (!ui.schedSelected || ui.schedSelected.slice(0, 7) !== ui.schedMonth) {
      var monthEvents = EVENTS.filter(function (ev) {
        return ev && ev.date && ev.date.slice(0, 7) <= ui.schedMonth && ui.schedMonth <= evEnd(ev).slice(0, 7);
      }).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
      var todayIso = isoDate(now);
      ui.schedSelected = monthEvents.some(function (ev) { return evCovers(ev, todayIso); }) ? todayIso : (monthEvents[0] ? monthEvents[0].date : todayIso);
      // 선택 하이라이트만 갱신
      $all('.cal-cell[data-iso]', cal).forEach(function (b) {
        b.classList.toggle('selected', b.getAttribute('data-iso') === ui.schedSelected);
      });
    }

    renderSchedDayDetail();
    renderSchedList();
    renderSchedNoticePreview();
    $('#scheduleMonthView').hidden = ui.schedView !== 'month';
    $('#scheduleListView').hidden = ui.schedView !== 'list';
    $all('.seg-toggle button').forEach(function (b) {
      var on = b.getAttribute('data-view') === ui.schedView;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  function eventCardHTML(ev, showDate) {
    var d = parseISO(ev.date);
    var range = evIsRange(ev);
    var dd = evDday(ev);
    return '<article class="event-card' + (range ? ' is-range' : '') + '" data-ev-id="' + esc(ev.id || '') + '">' +
      '<div class="ev-date ' + ev.type + '"><strong>' + d.getDate() + '</strong><small>' + (d.getMonth() + 1) + '월 ' + WEEK[d.getDay()] + '</small></div>' +
      '<div class="ev-body">' +
        '<div class="ev-chips"><span class="ev-chip ' + ev.type + '">' + EV_TYPE_LABEL[ev.type] + '</span>' +
          (range ? '<span class="ev-chip period">' + esc(evRangeText(ev)) + '</span>' : '') +
          '<span class="ev-chip dday' + (dd === '진행 중' ? ' is-live' : '') + '">' + esc(dd) + '</span>' +
          (ev.entryFee > 0 ? '<span class="ev-chip fee">참가비 ' + esc(fmtFee(ev.entryFee)) + '</span>' : '') +
          (ev.lunchOption ? '<span class="ev-chip lunch">🍱 도시락 신청</span>' : '') +
        '</div>' +
        '<h3 class="ev-card-title">' + esc(ev.title) + '</h3>' +
        '<p class="ev-card-meta">' + esc(ev.time) + ' · ' + esc(ev.place) + '</p>' +
        '<p class="ev-card-desc">' + esc(ev.desc) + '</p>' +
        eventApplyHTML(ev) +
      '</div>' +
    '</article>';
  }

  /* ----- 일정 참가 신청 (참가비 · 도시락) ----- */
  function fmtFee(fee) { return Number(fee) > 0 ? Number(fee).toLocaleString('ko-KR') + '원' : '무료'; }
  function appKey(sid, kidId) { return sid + ':' + kidId; }
  function scheduleAuthParams() {
    var pinMode = !authSession && !!PIN_SESSION;
    return { pinMode: pinMode, p_pin_name: pinMode ? PIN_SESSION.name : null, p_pin: pinMode ? PIN_SESSION.pin : null };
  }
  function eventApplyHTML(ev) {
    if (!ev || !ev.allowApply || !ev.id) return '';
    var kidId = state.activeKid;
    var app = myApplications[appKey(ev.id, kidId)];
    var feeRow = ev.entryFee > 0 ? '<span class="ev-fee">참가비 <b>' + esc(fmtFee(ev.entryFee)) + '</b></span>' : '';
    if (app) {
      return '<div class="ev-apply is-applied">' +
        '<div class="ev-apply-head"><span class="ev-applied-badge">✓ 신청 완료</span>' +
          '<span class="ev-applied-kid">' + esc(kidLineName(kidId)) + '</span></div>' +
        '<div class="ev-apply-meta">' + feeRow + (app.lunch_requested ? '<span class="ev-lunch-on">🍱 도시락 신청</span>' : '') + '</div>' +
        '<button type="button" class="btn-apply-cancel" data-apply-cancel="' + esc(ev.id) + '" data-apply-kid="' + esc(kidId) + '">신청 완료 · 취소</button>' +
      '</div>';
    }
    return '<div class="ev-apply">' +
      '<div class="ev-apply-meta">' + feeRow + (ev.lunchOption ? '<span class="ev-lunch-note">🍱 도시락 신청 받습니다</span>' : '') + '</div>' +
      (ev.lunchOption ? '<label class="ev-lunch"><input type="checkbox" data-apply-lunch="' + esc(ev.id) + '"><span>🍱 도시락 신청합니다</span></label>' : '') +
      '<button type="button" class="btn-apply" data-apply-go="' + esc(ev.id) + '" data-apply-kid="' + esc(kidId) + '">' + (isLoggedIn() ? '참가 신청' : '로그인 후 참가 신청') + '</button>' +
    '</div>';
  }
  function applyToSchedule(sid, kidId, btn) {
    if (!isLoggedIn()) { showToast('로그인 후 참가 신청할 수 있습니다'); return; }
    if (!sb || !realMode) { showToast('실서버 연결 후 참가 신청할 수 있습니다'); return; }
    var sidNum = Number(sid);
    var box = btn && btn.closest ? btn.closest('.ev-apply') : null;
    var chk = box ? box.querySelector('[data-apply-lunch]') : null;
    var lunch = !!(chk && chk.checked);
    var ap = scheduleAuthParams();
    if (btn) btn.disabled = true;
    rpcCall('apply_schedule', {
      p_schedule_id: sidNum, p_student_id: kidId, p_note: null,
      p_pin_name: ap.p_pin_name, p_pin: ap.p_pin, p_lunch_requested: lunch
    }).then(function (res) {
      var app = res && res.application ? res.application : null;
      if (app) myApplications[appKey(sidNum, kidId)] = app;
      showToast(kidLineName(kidId) + ' 참가 신청 완료' + (app && app.lunch_requested ? ' · 🍱 도시락 신청' : ''));
      renderSchedule();
      loadScheduleApplications();
    }).catch(function (err) {
      if (btn) btn.disabled = false;
      showToast('신청에 실패했습니다: ' + ((err && err.message) || err));
    });
  }
  function cancelScheduleApplication(sid, kidId) {
    if (!isLoggedIn()) { showToast('로그인 후 신청을 취소할 수 있습니다'); return; }
    if (!sb || !realMode) return;
    var sidNum = Number(sid);
    var ap = scheduleAuthParams();
    rpcCall('cancel_schedule_application', {
      p_schedule_id: sidNum, p_student_id: kidId, p_pin_name: ap.p_pin_name, p_pin: ap.p_pin
    }).then(function () {
      delete myApplications[appKey(sidNum, kidId)];
      showToast(kidLineName(kidId) + ' 참가 신청을 취소했습니다');
      renderSchedule();
      loadScheduleApplications();
    }).catch(function (err) {
      showToast('취소에 실패했습니다: ' + ((err && err.message) || err));
    });
  }
  function loadMyApplications() {
    if (!sb || !realMode || !KID_ORDER.length || !isLoggedIn()) { myApplications = {}; return Promise.resolve(); }
    var ap = scheduleAuthParams();
    return rpcCall('my_schedule_applications', {
      p_student_ids: KID_ORDER.slice(), p_pin_name: ap.p_pin_name, p_pin: ap.p_pin
    }).then(function (rows) {
      myApplications = {};
      (rows || []).forEach(function (r) { myApplications[appKey(r.schedule_id, r.student_id)] = r; });
      if (ui.tab === 'schedule') renderSchedule();
    }).catch(function () { /* noop */ });
  }

  function renderSchedDayDetail() {
    var box = $('#schedDayDetail');
    if (!ui.schedSelected) { box.innerHTML = ''; return; }
    var d = parseISO(ui.schedSelected);
    var evs = eventsOn(ui.schedSelected);
    var html = '<div class="day-detail-head"><span>' + (d.getMonth() + 1) + '월 ' + d.getDate() + '일 (' + WEEK[d.getDay()] + ')</span>' +
      (sameDay(d, todayDate()) ? '<span class="ev-chip dday">오늘</span>' : '') + '</div>';
    if (evs.length) {
      html += evs.map(function (ev) { return eventCardHTML(ev); }).join('');
    } else {
      html += '<div class="day-empty">이 날은 도장 일정이 없습니다. 정규 수련은 시간표대로 진행됩니다.</div>';
    }
    box.innerHTML = html;
  }

  function renderSchedList() {
    var box = $('#scheduleListView');
    var sorted = EVENTS.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    box.innerHTML = '<div class="album-list">' + sorted.map(function (ev) { return eventCardHTML(ev); }).join('') + '</div>';
  }

  function renderSchedNoticePreview() {
    var box = $('#schedNoticePreview');
    if (!NOTICES.length) { box.innerHTML = '<div class="day-empty">등록된 공지사항이 없습니다.</div>'; return; }
    box.innerHTML = NOTICES.slice(0, 2).map(noticeItemHTML).join('');
    bindNoticeAccordions(box);
  }

  /* =============== 공지사항 =============== */
  function noticeItemHTML(n, i) {
    return '<div class="notice-item' + (n.pinned ? ' is-pinned' : '') + '" data-id="' + n.id + '">' +
      '<button type="button" class="notice-q" aria-expanded="false">' +
        (n.pinned ? '<span class="n-pin" aria-label="상단 고정">📌</span>' : '') +
        '<span class="n-tag ' + n.tag + '">' + n.tag + '</span>' +
        '<strong>' + esc(n.title) + '</strong>' +
        '<time>' + n.date.slice(5).replace('-', '.') + '</time>' +
        '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>' +
      '</button>' +
      '<div class="notice-a">' + n.body.map(function (p) { return '<p>' + p + '</p>'; }).join('') + '</div>' +
    '</div>';
  }
  function bindNoticeAccordions(root) {
    $all('.notice-item', root).forEach(function (item) {
      var q = $('.notice-q', item);
      q.addEventListener('click', function () {
        var open = item.classList.toggle('open');
        q.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
    });
  }
  function renderNotices(openId) {
    var box = $('#noticeList');
    if (!NOTICES.length) { box.innerHTML = '<div class="day-empty">등록된 공지사항이 없습니다.</div>'; return; }
    box.innerHTML = NOTICES.map(noticeItemHTML).join('');
    bindNoticeAccordions(box);
    if (openId) {
      var target = $('.notice-item[data-id="' + openId + '"]', box);
      if (target) {
        target.classList.add('open');
        $('.notice-q', target).setAttribute('aria-expanded', 'true');
        setTimeout(function () { target.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 60);
      }
    }
  }

  /* =============== 수련앨범 =============== */
  function allAlbum() {
    var custom = state.customAlbum || [];
    return custom.concat(BASE_ALBUM).sort(function (a, b) {
      if (a.date === b.date) return (b.createdAt || 0) - (a.createdAt || 0);
      return a.date < b.date ? 1 : -1;
    });
  }
  function updateAlbumFilterOptions() {
    var sel = $('#albumDateFilter');
    if (!sel) return;
    var months = [];
    allAlbum().forEach(function (it) { var k = String(it.date || '').slice(0, 7); if (k && months.indexOf(k) < 0) months.push(k); });
    months.sort().reverse();
    var cur = ui.albumDate;
    sel.innerHTML = '<option value="all">전체 기간</option>' + months.map(function (k) {
      return '<option value="' + k + '">' + k.slice(0, 4) + '년 ' + Number(k.slice(5, 7)) + '월</option>';
    }).join('');
    if (cur !== 'all' && months.indexOf(cur) < 0) { ui.albumDate = 'all'; cur = 'all'; }
    sel.value = cur;
  }
  function renderAlbum() {
    var items = allAlbum();
    var chips = $('#albumClassChips');
    chips.innerHTML = CLASS_FILTERS.map(function (f) {
      var n = f.key === 'all' ? items.length : items.filter(function (it) { return it.cls === f.key; }).length;
      return '<button type="button" class="chip' + (ui.albumCls === f.key ? ' on' : '') + '" role="tab" aria-selected="' + (ui.albumCls === f.key) + '" data-cls="' + f.key + '">' + f.label + '<span class="cnt">' + n + '</span></button>';
    }).join('');
    $all('.chip', chips).forEach(function (c) {
      c.addEventListener('click', function () {
        ui.albumCls = c.getAttribute('data-cls');
        renderAlbum();
      });
    });
    $('#albumDateFilter').value = ui.albumDate;
    updateAlbumFilterOptions();

    var filtered = items.filter(function (it) {
      var okCls = ui.albumCls === 'all' || it.cls === ui.albumCls;
      var okDate = ui.albumDate === 'all' || it.date.slice(0, 7) === ui.albumDate;
      return okCls && okDate;
    });
    $('#albumCount').textContent = filtered.length + '개';

    var list = $('#albumList');
    if (!filtered.length) {
      list.innerHTML = '';
      var emptyText = $('#albumEmptyText');
      if (emptyText) {
        emptyText.textContent = items.length ? '조건에 맞는 수련 기록이 없습니다.' : '아직 올라온 수련 사진·영상이 없습니다. 관장님이 올려 주시면 여기에 보여 드릴게요.';
      }
      $('#albumEmpty').hidden = false;
      return;
    }
    $('#albumEmpty').hidden = true;
    list.innerHTML = filtered.map(albumCardHTML).join('');
    $all('.album-card', list).forEach(function (c) {
      c.addEventListener('click', function () {
        openAlbumModal(c.getAttribute('data-id'));
      });
    });
  }

  function albumCardHTML(it) {
    var isVideo = it.type === 'video';
    return '<button type="button" class="album-card" data-id="' + it.id + '">' +
      '<div class="album-thumb">' +
        thumbInner(it) +
        '<div class="thumb-shade"></div>' +
        '<span class="tg tg-type ' + it.type + '">' + (isVideo ? '▶ 영상' : '사진') + '</span>' +
        '<span class="tg tg-class">' + CLASS_LABEL[it.cls] + '</span>' +
        '<span class="tg tg-date">' + dateDot(it.date) + '</span>' +
        (isVideo ? '<span class="play-btn"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg></span><span class="duration">' + esc(it.duration || '0:20') + '</span>' : '') +
      '</div>' +
      '<div class="album-body">' +
        '<div class="album-title-row">' +
          '<h3 class="album-title">' + esc(it.title) + '</h3>' +
        '</div>' +
        '<div class="coach-note">' +
          '<span class="coach-avatar">師</span>' +
          '<div><small>관장님 코멘트</small><p>' + esc(it.comment) + '</p></div>' +
        '</div>' +
      '</div>' +
    '</button>';
  }

  /* ----- 앨범 모달 ----- */
  var modalTimer = null;
  function openAlbumModal(id) {
    var it = allAlbum().filter(function (x) { return x.id === id; })[0];
    if (!it) return;
    ui.modalItem = it;
    ui.modalPlaying = false;
    var media = $('#modalMedia');
    var isVideo = it.type === 'video';
    media.className = 'modal-media' + (isVideo ? ' is-video' : '');
    var thumbs = thumbInner(it);
    var embed = isVideo ? youtubeEmbed(it.videoUrl) : null;
    var directVideo = isVideo && !embed && it.imageUrl && /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(it.imageUrl);
    // modalMedia는 aspect 16/10 이므로 viewBox 보정은 CSS object-fit 으로 처리
    var html;
    if (embed) {
      html = '<iframe class="yt-frame" src="' + embed + '" title="' + esc(it.title) + '" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>';
    } else if (directVideo) {
      html = '<video class="scene" src="' + esc(it.imageUrl) + '" controls playsinline></video>';
    } else {
      html = thumbs + '<div class="thumb-shade"></div>';
      if (isVideo) {
        html += '<button type="button" class="play-btn" id="modalPlayBtn" aria-label="영상 재생"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg></button>' +
          '<span class="p-state">시연 영상 재생 중 · 실제 영상 파일 대신 미리보기입니다</span>' +
          '<div class="player-ui">' +
          '<button type="button" class="p-btn" id="modalPlayerBtn" aria-label="재생/일시정지"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg></button>' +
          '<span class="p-track"><span class="p-fill" id="modalFill"></span></span>' +
          '<span class="p-time" id="modalTime">0:00 / ' + esc(it.duration || '0:20') + '</span>' +
          '</div>';
      }
    }
    media.innerHTML = html;

    $('#modalMeta').innerHTML =
      '<span class="ev-chip ' + (isVideo ? 'contest' : 'exam') + '">' + (isVideo ? '영상' : '사진') + '</span>' +
      '<span class="ev-chip event">' + CLASS_LABEL[it.cls] + '</span>' +
      (it.kid && KIDS[it.kid] ? '<span class="ev-chip exam ev-chip-kid">' + badgeHTML(it.kid, 'is-xs') + KIDS[it.kid].name + '</span>' : '') +
      '<time>' + dateShort(it.date) + '</time>';
    $('#modalTitle').textContent = it.title;
    $('#modalComment').textContent = it.comment;

    $('#albumModal').hidden = false;
    document.body.style.overflow = 'hidden';

    if (isVideo && !embed && !directVideo) {
      $('#modalPlayBtn').addEventListener('click', function () { playModal(); });
      $('#modalPlayerBtn').addEventListener('click', function () { toggleModalPlay(); });
    }
  }

  function parseDur(s) {
    var p = String(s || '0:20').split(':').map(Number);
    return (p[0] || 0) * 60 + (p[1] || 0);
  }
  var playState = { elapsed: 0, total: 20, playing: false, started: 0 };
  function fmtSec(sec) { sec = Math.max(0, Math.floor(sec)); return Math.floor(sec / 60) + ':' + pad(sec % 60); }
  function playModal() {
    var it = ui.modalItem;
    if (!it || it.type !== 'video') return;
    var media = $('#modalMedia');
    if (ui.modalPlaying) return;
    ui.modalPlaying = true;
    playState.total = parseDur(it.duration);
    playState.started = Date.now() - playState.elapsed * 1000;
    media.classList.add('playing');
    $('#modalPlayerBtn').innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>';
    clearInterval(modalTimer);
    modalTimer = setInterval(function () {
      var el = (Date.now() - playState.started) / 1000;
      var ratio = Math.min(1, el / Math.max(playState.total, 1));
      // CSS 애니메이션(8초)과 시간 표시를 함께 진행
      playState.elapsed = Math.min(playState.total, (el / 8) * playState.total);
      $('#modalTime').textContent = fmtSec(playState.elapsed) + ' / ' + fmtSec(playState.total);
      if (el >= 8) {
        clearInterval(modalTimer);
        ui.modalPlaying = false;
        media.classList.remove('playing');
        playState.elapsed = 0;
        $('#modalTime').textContent = '0:00 / ' + fmtSec(playState.total);
        $('#modalPlayerBtn').innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>';
      }
    }, 120);
  }
  function toggleModalPlay() {
    var media = $('#modalMedia');
    if (ui.modalPlaying) {
      ui.modalPlaying = false;
      clearInterval(modalTimer);
      media.classList.remove('playing');
      playState.elapsed = (Date.now() - playState.started) / 8000 * playState.total;
      $('#modalPlayerBtn').innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>';
    } else {
      playModal();
    }
  }
  function closeAlbumModal() {
    $('#albumModal').hidden = true;
    document.body.style.overflow = '';
    clearInterval(modalTimer);
    ui.modalPlaying = false;
    mediaReset();
  }
  function mediaReset() { $('#modalMedia').innerHTML = ''; }

  /* =============== 미션·장비: 출석 통계 · 아이콘 · 캐릭터 · 화면 =============== */
  function attendanceStats(kidId) {
    var kid = KIDS[kidId];
    var att = state.attendance[kidId];
    var now = todayDate();
    var y = now.getFullYear(), m = now.getMonth() + 1;
    var days = new Date(y, m, 0).getDate();
    var presentDays = [];
    if (realMode) {
      var rlogs = dbAttendance[kidId] || {};
      for (var rd = 1; rd <= days; rd++) {
        var riso = y + '-' + pad(m) + '-' + pad(rd);
        if (rlogs[riso] && rlogs[riso].status !== 'absent') presentDays.push(rd);
      }
    } else {
      for (var d = 1; d <= days; d++) {
        var dt = new Date(y, m - 1, d);
        var dow = dt.getDay();
        var holiday = (m === 12 && d === 25);
        if (dow === 0 || holiday) continue;
        var isToday = sameDay(dt, now);
        var isPast = dt < now;
        var present = false;
        if (isToday) present = att.status !== 'none';
        else if (isPast) present = kid.absences.indexOf(d) < 0;
        if (present) presentDays.push(d);
      }
    }
    var monthPresent = presentDays.length;
    // 이번 주 월~토 6일 중 출석
    var monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    var weekPresent = 0;
    for (var i = 0; i < 6; i++) {
      var wd = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
      if (wd > now) continue;
      if (wd.getMonth() + 1 === m && wd.getFullYear() === y && presentDays.indexOf(wd.getDate()) >= 0) weekPresent++;
    }
    // 연속 등원 (수련일 기준)
    var streak = 0;
    if (realMode) {
      var sLogs = dbAttendance[kidId] || {};
      for (var rk = 0; rk < 62; rk++) {
        var rcd = new Date(now.getFullYear(), now.getMonth(), now.getDate() - rk);
        var rcdow = rcd.getDay();
        var rchol = rcd.getMonth() + 1 === 12 && rcd.getDate() === 25;
        if (rcdow === 0 || rchol) continue;
        var rhas = sLogs[isoDate(rcd)] && sLogs[isoDate(rcd)].status !== 'absent';
        if (sameDay(rcd, now)) {
          if (!rhas) continue;
          streak++;
        } else if (rhas) streak++;
        else break;
      }
    } else {
      for (var k = 0; k < 62; k++) {
        var cd = new Date(now.getFullYear(), now.getMonth(), now.getDate() - k);
        var cdow = cd.getDay();
        var chol = cd.getMonth() + 1 === 12 && cd.getDate() === 25;
        if (cdow === 0 || chol) continue;
        var pres;
        if (sameDay(cd, now)) pres = att.status !== 'none';
        else if (cd.getMonth() + 1 === m && cd.getFullYear() === y) pres = kid.absences.indexOf(cd.getDate()) < 0;
        else pres = true;
        if (sameDay(cd, now)) {
          if (!pres) continue;
          streak++;
        } else if (pres) streak++;
        else break;
      }
    }
    var rows = missionRows({ weekPresent: weekPresent, monthPresent: monthPresent, streak: streak });
    var done = 0;
    rows.forEach(function (r) { if (r.cur >= r.goal) done++; });
    return { monthPresent: monthPresent, weekPresent: weekPresent, streak: streak, missionsDone: done };
  }

  function missionRows(st) {
    return [
      { key: 'week', icon: 'week', title: '이번 주 개근 챌린지', desc: '이번 주 월~토 수련 6일 모두 출석', reward: 2, cur: st.weekPresent, goal: 6, unit: '일' },
      { key: 'month', icon: 'month', title: '이번 달 15회 출석', desc: '이번 달 출석 15회 달성', reward: 3, cur: st.monthPresent, goal: 15, unit: '회' },
      { key: 'streak', icon: 'streak', title: '연속 5일 등원', desc: '수련일 기준 5일 연속 등원', reward: 2, cur: st.streak, goal: 5, unit: '일' }
    ];
  }

  function missionIcon(kind) {
    if (kind === 'week') return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5.5" width="16" height="15" rx="3"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/><path d="m9 15 2.2 2.2 4-4.4"/></svg>';
    if (kind === 'month') return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="m8.2 12.3 2.5 2.5 5-5.2"/></svg>';
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5c1 3-2.5 4.4-2.5 8a2.9 2.9 0 0 0 5.8 0c0-1.3-.5-2.3-1.2-3.1 2 1 4.4 3.4 4.4 6.6a6.5 6.5 0 0 1-13 0c0-4.2 3.7-7.3 6.5-11.5Z"/></svg>';
  }

  var GEAR_IMG = {
    top: 'assets/gear-1-top.png',
    hakama: 'assets/gear-2-hakama.png',
    shinai: 'assets/gear-3-shinai.png',
    gasang: 'assets/gear-4-tare.png',
    gap: 'assets/gear-5-do.png',
    tenugui: 'assets/gear-6-tenugui.png',
    koteL: 'assets/gear-7-kote-left.png',
    koteR: 'assets/gear-8-kote-right.png',
    men: 'assets/gear-9-men.png'
  };

  function gearIconSVG(id) {
    var it = gearById(id);
    var label = it ? it.name : id;
    var srcImg = GEAR_IMG[id] || '';
    return '<img class="gear-img" src="' + srcImg + '" alt="' + esc(label) + ' 실물 장비 이미지" width="96" height="96" loading="eager" decoding="async">';
  }

  function avatarSVG(kidId) {
    var eq = state.gear[kidId].equipped;
    var hair = '#1B2A44';
    var uid = 'ks-' + kidId;
    function u(n) { return 'url(#' + uid + '-' + n + ')'; }
    var s = '<svg class="hero-avatar-svg" viewBox="0 0 240 300" role="img" aria-label="' + esc(rankOf(kidId) + ' ' + KIDS[kidId].name + ' 검도 캐릭터') + '">';

    // ===== defs: 그라데이션 · 패턴 =====
    s += '<defs>';
    s += '<linearGradient id="' + uid + '-skin" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FDE8D4"/><stop offset=".65" stop-color="#F9DBC0"/><stop offset="1" stop-color="#EFC5A2"/></linearGradient>';
    s += '<linearGradient id="' + uid + '-dobok" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#E2DDCE"/><stop offset=".2" stop-color="#FFFFFF"/><stop offset=".58" stop-color="#FBF9F3"/><stop offset="1" stop-color="#D9D2C0"/></linearGradient>';
    s += '<linearGradient id="' + uid + '-hakama" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2C4F8A"/><stop offset=".42" stop-color="#1B3764"/><stop offset="1" stop-color="#0C1D3D"/></linearGradient>';
    s += '<linearGradient id="' + uid + '-obi" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#173059"/><stop offset=".5" stop-color="#24447A"/><stop offset="1" stop-color="#102545"/></linearGradient>';
    s += '<linearGradient id="' + uid + '-pad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#315A96"/><stop offset=".45" stop-color="#1E3B69"/><stop offset="1" stop-color="#10254A"/></linearGradient>';
    s += '<linearGradient id="' + uid + '-pad2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#274B82"/><stop offset=".55" stop-color="#19335E"/><stop offset="1" stop-color="#0E2244"/></linearGradient>';
    s += '<linearGradient id="' + uid + '-lacquer" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#24436F"/><stop offset=".22" stop-color="#10223F"/><stop offset=".6" stop-color="#081425"/><stop offset="1" stop-color="#19325A"/></linearGradient>';
    s += '<linearGradient id="' + uid + '-steel" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FBFDFF"/><stop offset=".45" stop-color="#C8D2DE"/><stop offset=".75" stop-color="#94A2B2"/><stop offset="1" stop-color="#667383"/></linearGradient>';
    s += '<linearGradient id="' + uid + '-red" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#D63B2E"/><stop offset="1" stop-color="#84150F"/></linearGradient>';
    s += '<linearGradient id="' + uid + '-gold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F8E6B4"/><stop offset=".55" stop-color="#D7B166"/><stop offset="1" stop-color="#B18738"/></linearGradient>';
    s += '<linearGradient id="' + uid + '-leather" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8A6244"/><stop offset=".5" stop-color="#5A3D27"/><stop offset="1" stop-color="#332014"/></linearGradient>';
    s += '<linearGradient id="' + uid + '-bamboo" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#A9762E"/><stop offset=".28" stop-color="#EFD08D"/><stop offset=".58" stop-color="#D3A555"/><stop offset="1" stop-color="#936321"/></linearGradient>';
    s += '<radialGradient id="' + uid + '-glow" cx=".5" cy=".4" r=".6"><stop offset="0" stop-color="#FFFFFF" stop-opacity=".5"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/></radialGradient>';
    s += '<pattern id="' + uid + '-sashiko" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M2.5 0 L5 2.5 L2.5 5 L0 2.5 Z" fill="none" stroke="#BFB59E" stroke-width=".5" opacity=".55"/><circle cx="2.5" cy="2.5" r=".4" fill="#B4A98F" opacity=".5"/></pattern>';
    s += '<pattern id="' + uid + '-diamond" width="7" height="7" patternUnits="userSpaceOnUse"><path d="M3.5 0 L7 3.5 L3.5 7 L0 3.5 Z" fill="none" stroke="#7C96BE" stroke-width=".7" opacity=".55"/></pattern>';
    s += '<pattern id="' + uid + '-quilt" width="4" height="4" patternUnits="userSpaceOnUse"><path d="M0 1 H4 M0 3 H4" stroke="#6E88AE" stroke-width=".5" opacity=".5"/><path d="M1 0 V4 M3 0 V4" stroke="#08162E" stroke-width="1" opacity=".4"/></pattern>';
    s += '<pattern id="' + uid + '-tenugui" width="9" height="9" patternUnits="userSpaceOnUse"><path d="M0 4.5 Q2.25 1.4 4.5 4.5 Q6.75 7.6 9 4.5" fill="none" stroke="#E9EDF5" stroke-width=".55" opacity=".6"/><circle cx="4.5" cy="4.5" r=".55" fill="#E9EDF5" opacity=".55"/></pattern>';
    s += '</defs>';

    // ===== 바닥 그림자 · 발(죠리) =====
    s += '<ellipse cx="120" cy="283" rx="72" ry="11" fill="rgba(15,35,66,.13)"/>';
    s += '<ellipse cx="120" cy="282" rx="44" ry="6" fill="rgba(15,35,66,.15)"/>';
    s += '<rect x="80" y="261" width="35" height="16" rx="7" fill="#233B5F" stroke="#0D1E3A" stroke-width="1.4"/>';
    s += '<rect x="125" y="261" width="35" height="16" rx="7" fill="#233B5F" stroke="#0D1E3A" stroke-width="1.4"/>';
    s += '<path d="M97.5 262 V276 M142.5 262 V276" stroke="#0D1E3A" stroke-width="1.2" opacity=".75"/>';
    s += '<path d="M83 266 H113 M127 266 H157" stroke="rgba(255,255,255,.2)" stroke-width="1.3" stroke-linecap="round"/>';
    s += '<path d="M83 276 H112 M128 276 H157" stroke="#08152C" stroke-width="2" stroke-linecap="round"/>';

    // ===== 하의: 하카마 or 기본 수련 바지 =====
    if (eq.hakama) {
      s += '<path d="M82 186 H158 L179 271 Q179 274 176 274 H129 Q126 274 125 271 L120 242 L115 271 Q114 274 111 274 H64 Q61 274 61 271 Z" fill="' + u('hakama') + '" stroke="#091731" stroke-width="1.7" stroke-linejoin="round"/>';
      s += '<path d="M88 190 L72 268 H86 L99 190 Z" fill="#5A86C6" opacity=".22"/>';
      s += '<path d="M152 190 L170 268 H156 L143 190 Z" fill="#050F24" opacity=".38"/>';
      var pl = ['M95 191 L73 271', 'M107 191 L90 271', 'M120 192 L120 243', 'M133 191 L150 271', 'M145 191 L167 271'];
      for (var pi = 0; pi < pl.length; pi++) {
        s += '<path d="' + pl[pi] + '" stroke="#061327" stroke-width="2.4" fill="none" opacity=".9"/>';
        s += '<path d="' + pl[pi] + '" transform="translate(2.4 0)" stroke="rgba(130,170,230,.42)" stroke-width="1.1" fill="none"/>';
      }
      s += '<path d="M73 271 L90 271 L87 262 Z" fill="#0A1B38" opacity=".45"/>';
      s += '<path d="M150 271 L167 271 L153 262 Z" fill="#0A1B38" opacity=".45"/>';
      s += '<path d="M64 268 H112 M128 268 H176" stroke="rgba(201,165,92,.55)" stroke-width="1.3" stroke-dasharray="3 2"/>';
      s += '<path d="M82 184 H158 V195 H82 Z" fill="' + u('obi') + '" stroke="#0A1934" stroke-width="1.2"/>';
      s += '<path d="M83 188 H157" stroke="rgba(255,255,255,.14)" stroke-width="1"/>';
      s += '<rect x="112" y="183" width="17" height="13" rx="3.5" fill="#274C86" stroke="#0A1934" stroke-width="1.2"/>';
      s += '<path d="M116 196 Q113 208 109 218 M124 196 Q128 208 132 217" stroke="#1B3867" stroke-width="4.2" stroke-linecap="round" fill="none"/>';
      s += '<path d="M116 196 Q113 208 109 218 M124 196 Q128 208 132 217" stroke="rgba(255,255,255,.16)" stroke-width="1" stroke-linecap="round" fill="none"/>';
    } else {
      s += '<path d="M88 196 H117 L115 267 H86 Q82 267 82 262 L85 204 Z" fill="' + u('dobok') + '" stroke="#BDB5A2" stroke-width="1.5" stroke-linejoin="round"/>';
      s += '<path d="M152 196 H123 L125 267 H154 Q158 267 158 262 L155 204 Z" fill="' + u('dobok') + '" stroke="#BDB5A2" stroke-width="1.5" stroke-linejoin="round"/>';
      s += '<path d="M88 196 H117 L115 267 H86 Q82 267 82 262 L85 204 Z" fill="' + u('sashiko') + '"/>';
      s += '<path d="M152 196 H123 L125 267 H154 Q158 267 158 262 L155 204 Z" fill="' + u('sashiko') + '"/>';
      s += '<path d="M102 204 V263 M136 204 V263" stroke="rgba(150,140,118,.5)" stroke-width="1.2"/>';
      s += '<path d="M86 264 H114 M126 264 H154" stroke="rgba(150,140,118,.55)" stroke-width="1" stroke-dasharray="3 2"/>';
    }

    // ===== 상의: 흰 사시코 도복 상의 =====
    s += '<path d="M84 118 Q120 102 156 118 L163 196 Q120 209 77 196 Z" fill="' + u('dobok') + '" stroke="#B8AF9B" stroke-width="1.8" stroke-linejoin="round"/>';
    s += '<path d="M84 118 Q120 102 156 118 L163 196 Q120 209 77 196 Z" fill="' + u('sashiko') + '"/>';
    s += '<path d="M144 118 L156 118 L163 196 L149 200 Z" fill="rgba(105,96,78,.16)"/>';
    s += '<path d="M78 195 Q120 207 162 195 L161 201 Q120 213 79 201 Z" fill="rgba(105,96,78,.18)"/>';
    s += '<path d="M85 122 Q120 107 155 122" stroke="rgba(145,135,112,.55)" stroke-width="1" stroke-dasharray="2 1.5" fill="none"/>';
    s += '<path d="M89 133 Q85 160 81 192 M151 133 Q155 160 159 192" stroke="rgba(145,135,112,.42)" stroke-width="1" fill="none"/>';
    // 겉깃(남색 교차선) + 안깃 테두리
    s += '<path d="M98 107 L122 158" stroke="#C7BFAC" stroke-width="10.5" stroke-linecap="round" fill="none"/>';
    s += '<path d="M142 107 L118 158" stroke="#C7BFAC" stroke-width="10.5" stroke-linecap="round" fill="none"/>';
    s += '<path d="M100 108 L122 156" stroke="#1A3868" stroke-width="7.6" stroke-linecap="round" fill="none"/>';
    s += '<path d="M140 108 L118 156" stroke="#1A3868" stroke-width="7.6" stroke-linecap="round" fill="none"/>';
    s += '<path d="M100 108 L122 156" transform="translate(-1.6 0)" stroke="rgba(255,255,255,.22)" stroke-width="1.4" fill="none" stroke-linecap="round"/>';
    s += '<path d="M140 108 L118 156" transform="translate(-1.6 0)" stroke="rgba(255,255,255,.22)" stroke-width="1.4" fill="none" stroke-linecap="round"/>';
    s += '<path d="M101.5 110 L121.5 153 M138.5 110 L119.5 153" stroke="rgba(150,180,230,.55)" stroke-width=".8" stroke-dasharray="2.5 1.8" fill="none"/>';
    // 가슴 매듭 끈
    s += '<path d="M120 151 C110 143 105 151 111 156 C116 158 119 154 120 151 C121 154 124 158 129 156 C135 151 130 143 120 151 Z" fill="#F4F0E5" stroke="#B7AE99" stroke-width=".9"/>';
    s += '<path d="M120 152 Q116 164 111 173 M120 152 Q124 165 128 172" stroke="#E9E3D4" stroke-width="2.6" stroke-linecap="round" fill="none"/>';
    s += '<path d="M120 152 Q116 164 111 173 M120 152 Q124 165 128 172" stroke="#B9AF99" stroke-width="1" stroke-linecap="round" fill="none" opacity=".8"/>';
    s += '<circle cx="120" cy="151" r="3" fill="#FBF8EF" stroke="#B3AA95" stroke-width=".9"/>';

    // ===== 소매 (도복 상의) =====
    var slL = 'M93 121 Q70 133 56 168 L47 190 Q52 203 65 199 L78 176 Q88 152 97 134 Z';
    var slR = 'M147 121 Q170 133 184 168 L193 190 Q188 203 175 199 L162 176 Q152 152 143 134 Z';
    s += '<path d="' + slL + '" fill="' + u('dobok') + '" stroke="#B8AF9B" stroke-width="1.6" stroke-linejoin="round"/>';
    s += '<path d="' + slR + '" fill="' + u('dobok') + '" stroke="#B8AF9B" stroke-width="1.6" stroke-linejoin="round"/>';
    s += '<path d="' + slL + '" fill="' + u('sashiko') + '"/>';
    s += '<path d="' + slR + '" fill="' + u('sashiko') + '"/>';
    s += '<path d="M86 132 Q77 148 68 164 M80 146 Q71 164 62 178 M154 132 Q163 148 172 164 M160 146 Q169 164 178 178" stroke="rgba(140,130,108,.5)" stroke-width="1.2" fill="none" stroke-linecap="round"/>';
    s += '<path d="M61 171 Q70 178 78 177 M179 171 Q170 178 162 177" stroke="rgba(140,130,108,.42)" stroke-width="1.1" fill="none"/>';
    s += '<path d="M49 190 Q55 201 66 197 M191 190 Q185 201 174 197" stroke="rgba(201,165,92,.5)" stroke-width="1.1" fill="none" stroke-dasharray="3 2"/>';

    // ===== 갑 (가슴 보호대 · 광택 칠흑 셸 + 무네 퀼팅) =====
    if (eq.gap) {
      s += '<path d="M98 133 Q94 122 103 115 M142 133 Q146 122 137 115" stroke="#1A2C49" stroke-width="4.6" stroke-linecap="round" fill="none"/>';
      s += '<path d="M98 133 Q94 122 103 115 M142 133 Q146 122 137 115" stroke="rgba(255,255,255,.14)" stroke-width="1" stroke-linecap="round" fill="none"/>';
      s += '<path d="M84 136 Q120 124 156 136 L160 184 Q120 197 80 184 Z" fill="' + u('lacquer') + '" stroke="#B8934B" stroke-width="1.9" stroke-linejoin="round"/>';
      for (var xi = 94; xi <= 148; xi += 9) {
        s += '<path d="M' + xi + ' 140 Q' + (xi - 2) + ' 164 ' + (xi - 3) + ' 186" stroke="rgba(255,255,255,.09)" stroke-width="1" fill="none"/>';
      }
      s += '<path d="M88 143 Q102 136 115 136 L113 158 Q100 160 89 170 Z" fill="#9FC0EC" opacity=".2"/>';
      s += '<path d="M93 147 Q103 142 110 143" stroke="rgba(255,255,255,.55)" stroke-width="3.2" fill="none" stroke-linecap="round"/>';
      s += '<path d="M91 164 Q96 160 101 159" stroke="rgba(255,255,255,.28)" stroke-width="2" fill="none" stroke-linecap="round"/>';
      s += '<path d="M88 135 Q120 124 152 135 L152 151 Q120 143 88 151 Z" fill="' + u('pad') + '" stroke="#0B1B36" stroke-width="1.5" stroke-linejoin="round"/>';
      s += '<path d="M88 135 Q120 124 152 135 L152 151 Q120 143 88 151 Z" fill="' + u('diamond') + '"/>';
      s += '<path d="M92 138 Q120 129 148 138 L148 146 Q120 140 92 146 Z" fill="none" stroke="rgba(201,165,92,.6)" stroke-width=".8" stroke-dasharray="2 1.5"/>';
      s += '<circle cx="94" cy="134" r="3.1" fill="#1A2C49" stroke="#0A1528" stroke-width=".8"/>';
      s += '<circle cx="146" cy="134" r="3.1" fill="#1A2C49" stroke="#0A1528" stroke-width=".8"/>';
      s += '<path d="M94 134 L101 131 M146 134 L139 131" stroke="#27406A" stroke-width="2.2" stroke-linecap="round"/>';
      s += '<path d="M82 154 Q77 160 82 166 M158 154 Q163 160 158 166" stroke="#22385E" stroke-width="3" fill="none" stroke-linecap="round"/>';
      s += '<path d="M80 184 Q120 197 160 184" stroke="rgba(201,165,92,.7)" stroke-width="1.2" fill="none"/>';
      s += '<path d="M84 178 Q120 190 156 178" stroke="rgba(255,255,255,.14)" stroke-width="1" fill="none"/>';
    }

    // ===== 갑상 (5단 허리 보호대 · 가운데 珍 명패) =====
    if (eq.gasang) {
      s += '<path d="M77 178 Q65 182 67 198 Q68 206 64 211 M163 178 Q175 182 173 198 Q172 206 176 211" stroke="#1B365F" stroke-width="3.4" fill="none" stroke-linecap="round"/>';
      s += '<path d="M77 178 Q65 182 67 198 Q68 206 64 211 M163 178 Q175 182 173 198 Q172 206 176 211" stroke="rgba(255,255,255,.14)" stroke-width=".9" fill="none" stroke-linecap="round"/>';
      s += '<path d="M74 176 Q120 169 166 176 L167 193 Q120 187 73 193 Z" fill="' + u('pad') + '" stroke="#0A1934" stroke-width="1.5" stroke-linejoin="round"/>';
      s += '<path d="M76 182 Q120 176 164 182 M75 188 Q120 182 165 188" stroke="rgba(255,255,255,.14)" stroke-width="1" fill="none"/>';
      s += '<path d="M76 180 Q120 174 164 180" stroke="rgba(201,165,92,.4)" stroke-width=".8" fill="none" stroke-dasharray="3 2"/>';
      var flaps = [
        { x: 68, w: 17, b: 226 },
        { x: 154, w: 17, b: 226 },
        { x: 84, w: 20, b: 235 },
        { x: 136, w: 20, b: 235 },
        { x: 104, w: 32, b: 243 }
      ];
      for (var fi = 0; fi < flaps.length; fi++) {
        var fl = flaps[fi];
        var d = 'M' + fl.x + ' 190 H' + (fl.x + fl.w) + ' V' + (fl.b - 4) + ' Q' + (fl.x + fl.w) + ' ' + fl.b + ' ' + (fl.x + fl.w - 4) + ' ' + fl.b + ' H' + (fl.x + 4) + ' Q' + fl.x + ' ' + fl.b + ' ' + fl.x + ' ' + (fl.b - 4) + ' Z';
        s += '<path d="' + d + '" fill="' + u('pad2') + '" stroke="#08162E" stroke-width="1.4" stroke-linejoin="round"/>';
        s += '<path d="' + d + '" fill="' + u('quilt') + '"/>';
        for (var qy = 197; qy < fl.b - 3; qy += 6) {
          s += '<path d="M' + (fl.x + 2) + ' ' + qy + ' H' + (fl.x + fl.w - 2) + '" stroke="rgba(190,206,232,.22)" stroke-width=".8"/>';
        }
        s += '<path d="M' + (fl.x + 3) + ' 194 V' + (fl.b - 5) + ' M' + (fl.x + fl.w - 3) + ' 194 V' + (fl.b - 5) + '" stroke="rgba(201,165,92,.32)" stroke-width=".7" stroke-dasharray="2 1.6"/>';
      }
      s += '<rect x="109" y="199" width="22" height="27" rx="4" fill="#F6EEDB" stroke="#C9A55C" stroke-width="1.6"/>';
      s += '<rect x="111.2" y="201.2" width="17.6" height="22.6" rx="2.4" fill="none" stroke="rgba(201,165,92,.55)" stroke-width="1"/>';
      s += '<text x="120" y="219" text-anchor="middle" font-family="\'Noto Serif KR\',serif" font-size="16" font-weight="900" fill="#0F2342">珍</text>';
    }

    // ===== 죽도 손잡이 (손보다 먼저) =====
    if (eq.shinai) {
      s += '<path d="M171 223 L183 190" stroke="#9F957E" stroke-width="11.6" stroke-linecap="round"/>';
      s += '<path d="M171 223 L183 190" stroke="#F3EEE2" stroke-width="9" stroke-linecap="round"/>';
      s += '<path d="M167.5 218.5 L177 215 M169 212 L178.5 208.5 M170.8 205.5 L180.3 202 M172.3 199 L181.8 195.5 M173.8 193 L183.3 189.5" stroke="#C8B793" stroke-width="1"/>';
      s += '<path d="M168 219.5 L176 222.5 M170 213 L178 216 M171.8 206.5 L179.8 209.5 M173.4 200 L181.4 203 M175 193.5 L183 196.5" stroke="#D4C4A0" stroke-width=".9"/>';
      s += '<circle cx="170.6" cy="223.6" r="5.6" fill="#E9E2D2" stroke="#9F957E" stroke-width="1.1"/>';
    }

    // ===== 손 =====
    s += '<circle cx="56" cy="194" r="10.2" fill="' + u('skin') + '" stroke="#D8AE8A" stroke-width="1.2"/>';
    s += '<circle cx="184" cy="194" r="10.2" fill="' + u('skin') + '" stroke="#D8AE8A" stroke-width="1.2"/>';

    // ===== 호완 (좌/우) — 엄지·사지 분리 + 사슴가죽 손바닥 + 퀼팅 손목 보호대 =====
    function koteMarkup() {
      return '<path d="M67 156 Q61 172 57 188" stroke="#0B1B36" stroke-width="27.5" stroke-linecap="round" fill="none"/>' +
        '<path d="M67 156 Q61 172 57 188" stroke="' + u('pad') + '" stroke-width="24" stroke-linecap="round" fill="none"/>' +
        '<path d="M55 164 L75 168 M54 170 L73 174 M53 176 L72 180 M52 182 L71 186" stroke="rgba(190,208,235,.35)" stroke-width="1.5" stroke-linecap="round"/>' +
        '<path d="M55 166.5 L72 170.5 M54 172.5 L71 176.5 M53 178.5 L70 182.5 M52 184.5 L69 188.5" stroke="rgba(5,14,30,.6)" stroke-width="1.2" stroke-linecap="round"/>' +
        '<path d="M46 187 Q57 181 68 187" stroke="#D8C69C" stroke-width="1.6" fill="none"/>' +
        '<path d="M47 188 Q57 183 67 188" stroke="rgba(60,40,10,.5)" stroke-width=".7" fill="none"/>' +
        '<ellipse cx="57" cy="194" rx="15" ry="13.5" fill="' + u('pad') + '" stroke="#0A1934" stroke-width="1.5"/>' +
        '<path d="M50 193 Q58 186 66 193 Q64 204 56 205 Q49 202 50 193 Z" fill="' + u('leather') + '" stroke="#2A1B0F" stroke-width=".9"/>' +
        '<path d="M53 195 Q58 191 63 195 M54 199.5 Q58 196.5 62 199.5" stroke="rgba(255,255,255,.18)" stroke-width=".8" fill="none"/>' +
        '<rect x="44.5" y="198" width="10" height="14" rx="5" transform="rotate(-18 49.5 205)" fill="' + u('pad') + '" stroke="#0A1934" stroke-width="1.2"/>' +
        '<path d="M47 203 L52 204 M48 208 L53 209" stroke="rgba(201,165,92,.4)" stroke-width=".7"/>' +
        '<ellipse cx="68" cy="186" rx="6" ry="9" transform="rotate(28 68 186)" fill="' + u('pad') + '" stroke="#0A1934" stroke-width="1.2"/>' +
        '<ellipse cx="67" cy="188" rx="3" ry="5" transform="rotate(28 67 188)" fill="' + u('leather') + '" opacity=".75"/>' +
        '<path d="M49 188 Q57 183 65 188 M48 194 Q57 190 66 194 M49 200 Q57 197 65 200" stroke="rgba(201,165,92,.55)" stroke-width="1.1" fill="none" stroke-dasharray="2 1.2"/>' +
        '<path d="M61 194 Q63 189 68 187" stroke="rgba(255,255,255,.22)" stroke-width="1.2" fill="none" stroke-linecap="round"/>';
    }
    if (eq.koteR) s += '<g>' + koteMarkup() + '</g>';
    if (eq.koteL) s += '<g transform="translate(240 0) scale(-1 1)">' + koteMarkup() + '</g>';

    // ===== 죽도 코등이 · 칼날 =====
    if (eq.shinai) {
      s += '<ellipse cx="185.8" cy="181" rx="11" ry="4.2" transform="rotate(16 185.8 181)" fill="#14161B" stroke="#404A59" stroke-width="1.2"/>';
      s += '<ellipse cx="185.8" cy="179.6" rx="7.4" ry="2.3" transform="rotate(16 185.8 179.6)" fill="none" stroke="rgba(255,255,255,.22)" stroke-width=".8"/>';
      s += '<path d="M186 178 L213 89" stroke="#8B5C1F" stroke-width="9.6" stroke-linecap="round"/>';
      s += '<path d="M186 178 L213 89" stroke="' + u('bamboo') + '" stroke-width="7.6" stroke-linecap="round"/>';
      s += '<path d="M186 178 L213 89" transform="translate(-1.9 0)" stroke="rgba(96,58,12,.55)" stroke-width=".9"/>';
      s += '<path d="M186 178 L213 89" transform="translate(1.9 0)" stroke="rgba(96,58,12,.55)" stroke-width="1.1"/>';
      s += '<path d="M186 178 L213 89" transform="translate(-1 0)" stroke="rgba(255,244,210,.5)" stroke-width="1"/>';
      s += '<path d="M186 178 L213 89" transform="translate(.7 0)" stroke="rgba(255,244,210,.4)" stroke-width=".7"/>';
      s += '<path d="M188.5 154.5 L197.1 157.1 M195.2 132.2 L203.8 134.8 M202 110 L210.6 112.6" stroke="rgba(120,76,24,.8)" stroke-width="1.5" stroke-linecap="round"/>';
      s += '<path d="M188.7 156 L197.3 158.6 M195.4 133.6 L204 136.2 M202.2 111.4 L210.8 114" stroke="rgba(255,240,200,.4)" stroke-width=".8" stroke-linecap="round"/>';
      s += '<path d="M183.9 167.7 L193.5 170.6" stroke="#C2B8A2" stroke-width="5.2" stroke-linecap="round"/>';
      s += '<path d="M184.4 167.8 L193 170.4" stroke="#F4EFE3" stroke-width="3.8" stroke-linecap="round"/>';
      s += '<path d="M192.1 139 L202.5 142.2" stroke="#C2B8A2" stroke-width="5.4" stroke-linecap="round"/>';
      s += '<path d="M192.7 139.1 L201.9 141.9" stroke="#F4EFE3" stroke-width="4" stroke-linecap="round"/>';
      s += '<circle cx="197.3" cy="140.6" r="2.2" fill="#E7E0D0" stroke="#A79C84" stroke-width="1.2"/>';
      s += '<path d="M205.5 100.4 L213 89" stroke="#A89E88" stroke-width="10.2" stroke-linecap="round"/>';
      s += '<path d="M205.5 100.4 L213 89" stroke="#F6F2E8" stroke-width="8.2" stroke-linecap="round"/>';
      s += '<path d="M206 98 L212.4 88.4" stroke="rgba(160,150,128,.6)" stroke-width="1.1" stroke-dasharray="1.6 1.4"/>';
      s += '<path d="M188 175 L211 100" stroke="rgba(255,255,255,.28)" stroke-width="1.2" stroke-linecap="round"/>';
    }

    // ===== 귀 · 얼굴 =====
    s += '<circle cx="84" cy="94" r="7.2" fill="' + u('skin') + '" stroke="#DDB390" stroke-width="1.1"/>';
    s += '<circle cx="156" cy="94" r="7.2" fill="' + u('skin') + '" stroke="#DDB390" stroke-width="1.1"/>';
    s += '<path d="M85 92 Q88 95 86 99 M155 92 Q152 95 154 99" stroke="#E0B592" stroke-width="1.1" fill="none" stroke-linecap="round"/>';
    s += '<ellipse cx="120" cy="88" rx="36" ry="37" fill="' + u('skin') + '" stroke="#DDB390" stroke-width="1.4"/>';
    s += '<path d="M146 62 Q156 80 150 102 Q146 112 136 118 Q150 104 149 84 Z" fill="rgba(190,120,80,.12)"/>';
    s += '<ellipse cx="120" cy="78" rx="24" ry="15" fill="' + u('glow') + '"/>';

    if (!eq.men) {
      s += '<path d="M84 86 Q80 44 120 41 Q160 44 156 86 Q147 62 133 59 Q124 71 112 63 Q98 68 84 86 Z" fill="' + hair + '"/>';
      s += '<path d="M95 63 Q108 50 128 49" stroke="rgba(255,255,255,.16)" stroke-width="2.4" fill="none" stroke-linecap="round"/>';
      s += '<path d="M130 52 Q140 56 146 66" stroke="rgba(255,255,255,.1)" stroke-width="1.8" fill="none" stroke-linecap="round"/>';
      s += '<path d="M99 85.5 Q106 82 113 85.5 M127 85.5 Q134 82 141 85.5" stroke="#1B2A44" stroke-width="2.1" fill="none" stroke-linecap="round"/>';
      s += '<ellipse cx="106" cy="95.5" rx="3.9" ry="5.1" fill="#1B2A44"/><ellipse cx="134" cy="95.5" rx="3.9" ry="5.1" fill="#1B2A44"/>';
      s += '<circle cx="107.4" cy="93.6" r="1.5" fill="#fff"/><circle cx="135.4" cy="93.6" r="1.5" fill="#fff"/>';
      s += '<circle cx="104.8" cy="97.6" r=".8" fill="rgba(255,255,255,.55)"/><circle cx="132.8" cy="97.6" r=".8" fill="rgba(255,255,255,.55)"/>';
      s += '<ellipse cx="96" cy="106" rx="6.2" ry="3.5" fill="#F2A29B" opacity=".5"/><ellipse cx="144" cy="106" rx="6.2" ry="3.5" fill="#F2A29B" opacity=".5"/>';
      s += '<path d="M118.5 106.5 Q120 108.5 121.5 106.5" stroke="#D9A17E" stroke-width="1.4" fill="none" stroke-linecap="round"/>';
      s += '<path d="M112 111 Q120 119 128 111" stroke="#B05C4E" stroke-width="2.7" fill="none" stroke-linecap="round"/>';
      s += '<path d="M116 113.5 Q120 116 124 113.5" stroke="rgba(255,255,255,.4)" stroke-width="1.2" fill="none" stroke-linecap="round"/>';
    }

    // ===== 면수건 (호면 미착용 시) — 남색 바탕 + 전통 흰 무늬 + 이마 매듭 =====
    if (eq.tenugui && !eq.men) {
      s += '<path d="M82 72 Q120 53 158 72 L157 86 Q120 67 83 86 Z" fill="#1E3B6C" stroke="#0D2040" stroke-width="1.4" stroke-linejoin="round"/>';
      s += '<path d="M82 72 Q120 53 158 72 L157 86 Q120 67 83 86 Z" fill="' + u('tenugui') + '"/>';
      s += '<path d="M84 76 Q120 59 156 76 M83 82 Q120 64 157 82" stroke="rgba(255,255,255,.16)" stroke-width="1" fill="none"/>';
      s += '<path d="M83 86 Q120 67 157 86" stroke="rgba(201,165,92,.5)" stroke-width=".9" fill="none" stroke-dasharray="3 2"/>';
      s += '<path d="M157 74 Q169 70 175 80 Q168 87 158 82 Z" fill="#1E3B6C" stroke="#0D2040" stroke-width="1.2" stroke-linejoin="round"/>';
      s += '<path d="M157 78 Q169 84 167 99 Q158 95 154 86 Z" fill="#1B3664" stroke="#0D2040" stroke-width="1.2" stroke-linejoin="round"/>';
      s += '<path d="M160 75 Q168 74 172 79 M159 82 Q165 87 166 94" stroke="rgba(233,237,245,.5)" stroke-width="1.1" fill="none"/>';
      s += '<circle cx="157" cy="77.5" r="5.2" fill="#26477C" stroke="#0D2040" stroke-width="1.2"/>';
      s += '<circle cx="157" cy="77.5" r="2.2" fill="' + u('gold') + '" opacity=".85"/>';
    }

    // ===== 호면 (금속 면금 · 붉은 안쪽 테두리 · 멘다레 珍·聖 금자수) =====
    if (eq.men) {
      s += '<path d="M88 70 Q62 65 49 89 Q47 97 58 101 Q75 105 91 96 Z" fill="' + u('pad') + '" stroke="#0A1934" stroke-width="1.5" stroke-linejoin="round"/>';
      s += '<path d="M88 70 Q62 65 49 89 Q47 97 58 101 Q75 105 91 96 Z" fill="' + u('diamond') + '"/>';
      s += '<path d="M86 74 Q65 71 54 90 M87 79 Q70 77 58 92 M88 85 Q74 84 64 95 M89 91 Q79 91 72 99" stroke="rgba(190,208,235,.3)" stroke-width="1" fill="none" stroke-linecap="round"/>';
      s += '<path d="M86 73 Q63 69 52 89 Q51 96 59 99 Q75 102 89 94" fill="none" stroke="rgba(201,165,92,.55)" stroke-width=".9" stroke-dasharray="2.4 1.8"/>';
      s += '<text x="68" y="91" text-anchor="middle" font-family="\'Noto Serif KR\',serif" font-size="15" font-weight="900" fill="' + u('gold') + '" stroke="#7A5A1E" stroke-width=".4">珍</text>';
      s += '<path d="M152 70 Q178 65 191 89 Q193 97 182 101 Q165 105 149 96 Z" fill="' + u('pad') + '" stroke="#0A1934" stroke-width="1.5" stroke-linejoin="round"/>';
      s += '<path d="M152 70 Q178 65 191 89 Q193 97 182 101 Q165 105 149 96 Z" fill="' + u('diamond') + '"/>';
      s += '<path d="M154 74 Q175 71 186 90 M153 79 Q170 77 182 92 M152 85 Q166 84 176 95 M151 91 Q161 91 168 99" stroke="rgba(190,208,235,.3)" stroke-width="1" fill="none" stroke-linecap="round"/>';
      s += '<path d="M154 73 Q177 69 188 89 Q189 96 181 99 Q165 102 151 94" fill="none" stroke="rgba(201,165,92,.55)" stroke-width=".9" stroke-dasharray="2.4 1.8"/>';
      s += '<text x="172" y="91" text-anchor="middle" font-family="\'Noto Serif KR\',serif" font-size="15" font-weight="900" fill="' + u('gold') + '" stroke="#7A5A1E" stroke-width=".4">聖</text>';
      s += '<path d="M80 72 Q78 34 120 31 Q162 34 160 72 Q120 84 80 72 Z" fill="' + u('pad') + '" stroke="#0A1934" stroke-width="1.5"/>';
      s += '<path d="M80 72 Q78 34 120 31 Q162 34 160 72 Q120 84 80 72 Z" fill="' + u('quilt') + '"/>';
      s += '<path d="M96 48 Q108 37 126 36" stroke="rgba(255,255,255,.3)" stroke-width="3.4" fill="none" stroke-linecap="round"/>';
      s += '<path d="M88 62 Q104 53 120 52 Q140 54 152 62" stroke="rgba(190,208,235,.25)" stroke-width="1" fill="none"/>';
      s += '<path d="M84 69 Q120 56 156 69" stroke="#A17C3C" stroke-width="6" fill="none" stroke-linecap="round"/>';
      s += '<path d="M84 69 Q120 56 156 69" stroke="#D8B778" stroke-width="4" fill="none" stroke-linecap="round"/>';
      s += '<path d="M88 67.5 Q120 56 152 67.5" stroke="rgba(255,255,255,.35)" stroke-width="1" fill="none"/>';
      for (var rv = 0; rv < 5; rv++) {
        var rx = 92 + rv * 14;
        s += '<circle cx="' + rx + '" cy="64.3" r="1.1" fill="#6B5320"/>';
      }
      s += '<path d="M88 61 Q120 54 152 61 L152 103 Q120 114 88 103 Z" fill="#0C1729" stroke="' + u('steel') + '" stroke-width="5.4" stroke-linejoin="round"/>';
      s += '<path d="M91 64 Q120 58 149 64 L149 100 Q120 110 91 100 Z" fill="none" stroke="' + u('red') + '" stroke-width="2.6" stroke-linejoin="round"/>';
      s += '<path d="M92 65 Q120 60 148 65 L148 99 Q120 108 92 99 Z" fill="#0A1424"/>';
      var hy = [68, 74.5, 81, 87.5, 94, 100];
      for (var hi = 0; hi < hy.length; hi++) {
        s += '<path d="M92 ' + hy[hi] + ' Q120 ' + (hy[hi] - 5) + ' 148 ' + hy[hi] + '" stroke="' + u('steel') + '" stroke-width="2.5" fill="none" stroke-linecap="round"/>';
      }
      var vx = [99, 108, 120, 132, 141];
      for (var vi = 0; vi < vx.length; vi++) {
        var wv = vx[vi] === 120 ? 3.2 : 2.4;
        s += '<path d="M' + vx[vi] + ' 62 Q' + (vx[vi] - 1) + ' 86 ' + vx[vi] + ' 104" stroke="' + u('steel') + '" stroke-width="' + wv + '" fill="none" stroke-linecap="round"/>';
      }
      s += '<path d="M95 69 Q120 64 145 69" stroke="rgba(255,255,255,.5)" stroke-width="1" fill="none"/>';
      s += '<path d="M93 104 Q120 114 147 104 L143 124 Q120 138 97 124 Z" fill="' + u('pad2') + '" stroke="#0A1934" stroke-width="1.5" stroke-linejoin="round"/>';
      s += '<path d="M95 110 Q120 119 145 110 M96 116 Q120 125 144 116 M98 122 Q120 130 142 122" stroke="rgba(190,208,235,.32)" stroke-width="1.2" fill="none"/>';
      s += '<path d="M120 108 V134" stroke="rgba(8,20,40,.6)" stroke-width="1.1"/>';
      s += '<path d="M106 108 V131 M134 108 V131" stroke="rgba(201,165,92,.35)" stroke-width=".8" stroke-dasharray="2 1.5"/>';
      s += '<path d="M100 129 Q120 140 140 129" stroke="rgba(201,165,92,.5)" stroke-width=".9" fill="none" stroke-dasharray="2.5 1.8"/>';
      if (eq.tenugui) {
        s += '<path d="M92 60 Q120 50 148 60 L148 64 Q120 55 92 64 Z" fill="#1E3B6C" stroke="#0D2040" stroke-width=".8"/>';
        s += '<path d="M92 60 Q120 50 148 60 L148 64 Q120 55 92 64 Z" fill="' + u('tenugui') + '"/>';
      }
    }
    s += '</svg>';
    return s;
  }

  function renderMission() {
    var kidId = state.activeKid;
    var hero = $('#missionHero');
    if (!hero) return;
    var kid = KIDS[kidId];
    if (!kid) { renderMissionGuest(); return; }
    setMissionPersonalHidden(false);
    var missionGuest = $('#missionGuest');
    if (missionGuest) { missionGuest.hidden = true; missionGuest.innerHTML = ''; }
    var g = state.gear[kidId];
    var stk = state.stickers[kidId] || 0;
    var life = state.lifetime[kidId] || stk;
    var lv = levelInfo(kidId);
    var st = attendanceStats(kidId);
    var unlockedN = unlockedCount(kidId);
    var allUnlocked = unlockedN >= GEAR_IDS.length;
    var next = nextGear(kidId);
    var lastReq = GEAR[GEAR.length - 1].req;
    var fx = ui.levelUpFx === kidId;

    var starSlots = '';
    var slots = Math.max(5, lv.stars);
    for (var i = 0; i < slots; i++) starSlots += '<i class="' + (i < lv.stars ? 'on' : '') + '">' + (i < lv.stars ? '★' : '☆') + '</i>';

    var equippedList = GEAR.filter(function (it) { return g.equipped[it.id]; });
    var equipChips = equippedList.map(function (it) { return '<span class="eq-chip">' + esc(it.name) + '</span>'; }).join('');

    var nextHTML;
    if (next) {
      var pct = Math.min(100, Math.round(stk / next.req * 100));
      nextHTML = '<div class="next-gear">' +
        '<div class="ng-head"><span>다음 목표 <b>' + esc(next.name) + '</b></span><span class="ng-left">' + (next.req - stk) + '개 남음</span></div>' +
        '<div class="ng-bar"><i style="width:' + pct + '%"></i></div>' +
        '<div class="ng-foot"><span>스티커 ' + stk + ' / ' + next.req + '개</span><span>호면까지 ' + Math.max(0, lastReq - stk) + '개</span></div>' +
      '</div>';
    } else {
      nextHTML = '<div class="next-gear is-complete"><div class="ng-head"><span>🏅 <b>장비 9/9 풀세트 완성!</b></span><span class="ng-left">레벨업 가능</span></div></div>';
    }

    var luHTML = '<div class="levelup-box' + (allUnlocked ? ' is-ready' : '') + '">' +
      '<div class="lu-info">' +
        '<small>수련 레벨 · 다음 목표 ' + esc(nextLevelName(kidId)) + '</small>' +
        '<strong>Lv.' + lv.level + ' ' + esc(lv.name) + '</strong>' +
        '<span>' + (allUnlocked ? '장비 9/9 완성! 레벨업 버튼을 눌러 보세요' : (next ? next.name + '까지 ' + (next.req - stk) + '개 남았어요' : '')) + '</span>' +
      '</div>' +
      (allUnlocked
        ? '<button type="button" class="btn-levelup" id="levelUpBtn" data-kid="' + kidId + '">✨ 레벨업 하기!</button>'
        : '<button type="button" class="btn-levelup" disabled>🔒 장비 ' + unlockedN + '/9</button>') +
    '</div>';

    var lastLog = (state.levelLog[kidId] || [])[0];
    var medalLog = lastLog ? '<div class="medal-log">🏅 ' + lastLog.date.slice(2).replace(/-/g, '.') + ' · Lv.' + lastLog.from + ' ' + esc(levelName(lastLog.from)) + ' → Lv.' + lastLog.to + ' ' + esc(lastLog.name) + ' 달성 · 훈장 ★' + (lastLog.stars != null ? lastLog.stars : lastLog.to - 1) + '</div>' : '';

    hero.innerHTML =
      '<article class="card hero-card' + (lv.level > 1 ? ' is-royal' : '') + (fx ? ' levelup-burst' : '') + '">' +
        '<div class="hero-top">' +
          '<div class="hero-id">' +
            '<div class="hero-name-row">' + badgeHTML(kidId) + '<strong class="hero-name">' + kid.name + '</strong><span class="lv-badge">Lv.' + lv.level + '</span></div>' +
            '<div class="hero-sub"><span class="hero-lv-name">' + esc(lv.name) + '</span> · ' + kid.clsName + ' · ' + kid.grade + '</div>' +
          '</div>' +
          '<div class="sticker-pill"><span>★</span><strong>' + stk + '</strong><small>칭찬 스티커</small></div>' +
        '</div>' +
        combatCardHTML(kidId) +
        '<div class="hero-stage">' +
          avatarSVG(kidId) +
          '<div class="stage-medals"><span class="star-slots">' + starSlots + '</span><span class="stage-total">누적 ' + life + '개</span></div>' +
        '</div>' +
        '<div class="equip-chips">' + equipChips + '</div>' +
        medalLog +
        '<div class="hero-stats">' +
          '<div><strong>' + st.monthPresent + '<span>회</span></strong><small>이번 달 출석</small></div>' +
          '<div><strong>' + st.missionsDone + '<span>/3</span></strong><small>출석 미션 달성</small></div>' +
          '<div><strong>' + unlockedN + '<span>/9</span></strong><small>해금 장비</small></div>' +
        '</div>' +
        nextHTML +
        luHTML +
        (fx ? '<div class="burst-sparkles" aria-hidden="true"><i>✦</i><i>★</i><i>✦</i><i>★</i><i>✦</i><i>★</i></div>' : '') +
      '</article>';

    var rows = missionRows(st);
    $('#missionList').innerHTML = '<article class="card mission-card">' +
      '<div class="seg-head"><h2>이번 달 출석 미션</h2><span class="seg-sub">달성하면 스티커 보너스</span></div>' +
      '<ul class="mission-list">' + rows.map(function (r) {
        var done = r.cur >= r.goal;
        var pct = Math.min(100, Math.round(r.cur / r.goal * 100));
        return '<li class="mission-item' + (done ? ' is-done' : '') + '">' +
          '<span class="m-icon">' + missionIcon(r.icon) + '</span>' +
          '<div class="m-body">' +
            '<div class="m-top"><strong>' + esc(r.title) + '</strong><span class="m-state">' + (done ? '달성 · +' + r.reward + '★' : '보상 +' + r.reward + '★') + '</span></div>' +
            '<p class="m-desc">' + esc(r.desc) + '</p>' +
            '<div class="m-progress"><div class="m-bar"><i style="width:' + pct + '%"></i></div><span>' + r.cur + ' / ' + r.goal + r.unit + '</span></div>' +
          '</div>' +
        '</li>';
      }).join('') + '</ul>' +
    '</article>';

    var logs = state.stickerLog[kidId] || [];
    var shown = ui.logExpanded ? logs : logs.slice(0, 5);
    $('#stickerHistory').innerHTML = '<article class="card sticker-card">' +
      '<div class="seg-head"><h2>최근 받은 칭찬 스티커</h2><span class="seg-sub">이번 레벨 ' + stk + '개 · 누적 ' + life + '개</span></div>' +
      (logs.length
        ? '<ul class="sticker-log">' + shown.map(function (e) {
            var d = String(e.date || '').slice(5).replace('-', '.');
            var cls = (e.kind === 'level' ? 'is-level' : (e.delta > 1 ? 'is-bonus' : ''));
            return '<li class="' + cls + '">' +
              '<span class="sl-date">' + d + '</span>' +
              '<span class="sl-reason">' + esc(e.reason) + '</span>' +
              '<b class="sl-delta">' + (e.delta ? '+' + e.delta : '★') + '</b>' +
            '</li>';
          }).join('') + '</ul>' +
          (logs.length > 5 ? '<button type="button" class="log-more" id="stickerLogMore">' + (ui.logExpanded ? '접기 ▴' : '전체 ' + logs.length + '건 보기 ▾') + '</button>' : '')
        : '<div class="log-empty">아직 받은 칭찬 스티커가 없어요. 관장님 모드에서 칭찬 스티커를 받아 보세요.</div>') +
    '</article>';

    $('#gearCount').textContent = unlockedN + '/9';
    var cyc = $('#gearCycleLabel');
    if (cyc) cyc.textContent = lv.level > 1 ? 'Lv.' + lv.level + ' 고급 도전' : 'Lv.1 기본 도전';
    var grid = $('#gearGrid');
    grid.innerHTML = GEAR.map(function (it, idx) {
      var unlocked = g.unlocked.indexOf(it.id) >= 0;
      var equipped = !!g.equipped[it.id];
      var canUnlock = !unlocked && stk >= it.req;
      var cls = 'gear-card' + (unlocked ? ' is-unlocked' : canUnlock ? ' is-ready' : ' is-locked') + (equipped ? ' is-equipped' : '') + (lv.level > 1 ? ' is-royal' : '');
      var stateText, btn;
      if (unlocked) {
        if (equipped) {
          stateText = it.id === 'top' ? '기본 지급' : '해금 · 착용 중';
          btn = it.id === 'top'
            ? '<span class="gear-btn is-static">기본 착용</span>'
            : '<button type="button" class="gear-btn is-on" data-equip="' + it.id + '">장착 중 · 해제</button>';
        } else {
          stateText = '해금 완료 · 장착 대기';
          btn = '<button type="button" class="gear-btn is-equip" data-equip="' + it.id + '">장착하기</button>';
        }
      } else if (canUnlock) {
        stateText = '해금 가능!';
        btn = '<button type="button" class="gear-btn is-equip" data-equip="' + it.id + '">해금하기</button>';
      } else {
        stateText = (it.req - stk) + '개 남음';
        btn = '<button type="button" class="gear-btn is-locked" disabled>🔒 ' + (it.req - stk) + '개 남음</button>';
      }
      var barPct = it.req === 0 ? 100 : Math.min(100, Math.round(stk / it.req * 100));
      var gaugeText = it.req === 0 ? '기본 장비' : (unlocked ? '필요 ' + it.req + '개 완료' : stk + ' / ' + it.req + '개');
      return '<article class="' + cls + '" data-gear="' + it.id + '">' +
        '<div class="gear-top"><span class="gear-no">' + (idx + 1) + '</span>' + (equipped ? '<span class="gear-tag">착용 중</span>' : (unlocked ? '<span class="gear-tag is-off">해금</span>' : '<span class="gear-tag is-lock">🔒</span>')) + '</div>' +
        '<div class="gear-ic">' + gearIconSVG(it.id) + '</div>' +
        '<h3>' + esc(it.name) + '</h3>' +
        '<p class="gear-sub">' + esc(it.sub) + '</p>' +
        '<div class="gear-gauge"><div class="g-bar"><i style="width:' + barPct + '%"></i></div><span>' + gaugeText + '</span></div>' +
        '<p class="gear-state">' + stateText + '</p>' +
        btn +
      '</article>';
    }).join('');

    $all('[data-equip]', grid).forEach(function (b) {
      b.addEventListener('click', function () { toggleEquip(kidId, b.getAttribute('data-equip')); });
    });
    var more = $('#stickerLogMore');
    if (more) more.addEventListener('click', function () { ui.logExpanded = !ui.logExpanded; renderMission(); });
    var lu = $('#levelUpBtn');
    if (lu) lu.addEventListener('click', function () { doLevelUp(kidId); });
  }

  /* =============== 장비·미션: 로그인 전(관원 미연결) 안내 =============== */
  function setMissionPersonalHidden(hidden) {
    ['#gearCount', '#missionHero', '#missionList', '#stickerHistory', '#gearHead', '#gearGrid', '#missionNote'].forEach(function (sel) {
      var el = $(sel);
      if (el) el.hidden = hidden;
    });
    if (hidden) {
      // 숨긴 개인 카드 안에 이전 로그인 관원 데이터가 남지 않도록 비운다
      ['#missionHero', '#missionList', '#stickerHistory', '#gearGrid'].forEach(function (sel) {
        var el = $(sel);
        if (el) el.innerHTML = '';
      });
      var cyc = $('#gearCycleLabel'); if (cyc) cyc.textContent = '';
      var gc = $('#gearCount'); if (gc) gc.textContent = '0/9';
    }
  }
  function renderMissionGuest() {
    setMissionPersonalHidden(true);
    var box = $('#missionGuest');
    if (!box) return;
    box.hidden = false;
    box.innerHTML = guestCardHTML('mission');
    bindGuestLogin(box);
  }

  /* =============== 관장님 모드 (PIN 잠금 · 실서버 RPC) =============== */
  function rpcCall(name, params) {
    if (!sb) return Promise.reject(new Error('서버 설정 없음'));
    return sb.rpc(name, params).then(function (res) {
      if (res.error) throw new Error(res.error.message || '요청에 실패했습니다.');
      return res.data;
    });
  }

  function applyAdminRoleUI() {
    var isShuttle = ADMIN.unlocked && ADMIN.role === 'shuttle';
    var isDirector = ADMIN.unlocked && ADMIN.role === 'director';
    var bar = $('#adminRoleBar');
    if (bar) bar.hidden = !isShuttle;
    var titleEl = $('#adminViewTitle');
    if (titleEl) titleEl.textContent = isShuttle ? '차량실장님 모드' : '관장님 모드';
    var desc = $('#adminViewDesc');
    if (desc) desc.textContent = isShuttle
      ? '차량실장님 모드입니다 — 실시간 차량 운행, 오늘 차량 코스, 탑승 명단, 변경 신청 처리만 표시됩니다.'
      : '등원·하원을 처리하면 학부모 화면에 즉시 반영됩니다. 수련앨범 사진·영상 업로드와 홈페이지로 접수된 문의 확인도 여기서 합니다.';
    var pinCard = $('#adminShuttlePinCard');
    if (pinCard) pinCard.hidden = !isDirector;
    $all('#adminSubtabs [data-admin-tab]').forEach(function (b) {
      var isShuttleTab = b.getAttribute('data-admin-tab') === 'shuttle';
      b.hidden = isShuttle && !isShuttleTab;
    });
    var lockBtn = $('#adminLockBtn');
    if (lockBtn) lockBtn.textContent = isShuttle ? '차량실장님 모드 로그아웃' : '관장님 모드 잠그기';
    updateDirectorSwitchUI();
  }

  function renderAdmin() {
    var lockEl = $('#adminLock'), bodyEl = $('#adminBody');
    if (lockEl) lockEl.hidden = ADMIN.unlocked;
    if (bodyEl) bodyEl.hidden = !ADMIN.unlocked;
    applyAdminRoleUI();
    if (!ADMIN.unlocked) return;
    if (sb) {
      if (ADMIN.role === 'shuttle') {
        showAdminSec('shuttle');
        loadInstructorShuttle();
        return;
      }
      renderAdminReal(); renderScheduleApps(); renderInquiries(); loadInquiries(); loadScheduleApplications(); loadJoinRequests(); showAdminSec(ui.adminSec || 'dash'); return;
    }
    renderAdminDemo();
  }

  /* ----- 관장님 모드: 신규 관원 가입 신청 (대기 목록 · 승인/반려) ----- */
  function loadJoinRequests() {
    if (!sb || !ADMIN.pin) return Promise.resolve();
    return rpcCall('instructor_list_join_requests', { p_pin: ADMIN.pin }).then(function (data) {
      var d = data || {};
      var next = { pending: Array.isArray(d.pending) ? d.pending : [], recent: Array.isArray(d.recent) ? d.recent : [] };
      // 대기·최근 처리 목록이 그대로면 다시 그리지 않는다 (입력 중인 승인폼 값 보존)
      var sig = JSON.stringify(next.pending.map(function (x) { return [x.id, x.status, x.created_at]; })) + '|' +
        JSON.stringify(next.recent.map(function (x) { return [x.id, x.status, x.reviewed_at]; }));
      ADMIN.joinReqs = next;
      if (sig === ADMIN.joinSig) return;
      ADMIN.joinSig = sig;
      renderAdminJoinReqs();
      if (ui.tab === 'admin' && ui.adminSec === 'dash') renderDirectorDashboard();
    }).catch(function () { /* 목록은 다음 기회에 다시 */ });
  }
  function renderAdminJoinReqs() {
    var box = $('#adminJoinReqs');
    if (!box) return;
    var jr = ADMIN.joinReqs || { pending: [], recent: [] };
    var pending = jr.pending || [];
    if (!pending.length) { box.innerHTML = ''; return; }
    var rankOpts = function (cur) {
      return RANK_OPTIONS.map(function (r) { return '<option value="' + r + '"' + (cur === r ? ' selected' : '') + '>' + r + '</option>'; }).join('');
    };
    box.innerHTML = '<article class="card join-admin-card" id="adminJoinCard">' +
      '<div class="seg-head"><h2>🆕 신규 관원 가입 신청 (' + pending.length + '건)</h2><span class="seg-sub">승인하면 명부 등록 · 카톡 계정 자동 연결</span></div>' +
      pending.map(function (r) {
        var adult = r.class_name === '성인부';
        var meta = '<span>구분 <b>' + (adult ? '🥋 성인부' : '🧒 유초등부') + '</b></span>' +
          '<span>성별 <b>' + (r.gender ? esc(r.gender) : '미입력') + '</b></span>' +
          (r.grade && !adult ? '<span>학교·학년 <b>' + esc(r.grade) + '</b></span>' : '') +
          '<span>단·급수 <b>' + esc(r.belt || '무급') + '</b></span>' +
          (r.class_time ? '<span>시간대 <b>' + esc(r.class_time) + '</b></span>' : '') +
          '<span>희망 번호 <b>' + (r.desired_pin ? esc(r.desired_pin) : '자동 생성') + '</b></span>' +
          (r.user_id ? '<span class="join-req-link">🔗 카톡 로그인 자동 연결</span>' : '<span class="join-req-link is-none">로그인 계정 없음</span>') +
          (r.memo ? '<span class="join-req-memo">💬 ' + esc(r.memo) + '</span>' : '');
        return '<div class="join-req" data-join-req="' + esc(r.id) + '">' +
          '<div class="join-req-head">' +
            '<span class="join-req-avatar">' + esc(initialOf(r.name)) + '</span>' +
            '<div class="join-req-info"><strong>' + esc(r.name) + '<em class="join-req-class">' + (adult ? '🥋 성인부' : '🧒 유초등부') + '</em></strong>' +
              '<small>📞 ' + esc(phoneFmt(r.phone)) + (r.user_id ? ' · 카톡 로그인 신청' : '') + ' · 신청 ' + esc(r.created_at || '') + '</small></div>' +
          '</div>' +
          '<div class="join-req-meta">' + meta + '</div>' +
          '<div class="join-req-fields">' +
            '<label><span>성별</span><select data-jr-gender="' + esc(r.id) + '" aria-label="' + esc(r.name) + ' 승인 성별"><option value="">미입력</option><option value="남"' + (r.gender === '남' ? ' selected' : '') + '>♂ 남</option><option value="여"' + (r.gender === '여' ? ' selected' : '') + '>♀ 여</option></select></label>' +
            '<label><span>급수·단수</span><select data-jr-belt="' + esc(r.id) + '" aria-label="' + esc(r.name) + ' 승인 급수·단수">' + rankOpts(r.belt || '무급') + '</select></label>' +
            '<label><span>수업 시간</span><input type="text" data-jr-time="' + esc(r.id) + '" value="' + esc(r.class_time || '') + '" placeholder="' + (adult ? '예) 19:30 – 21:00' : '예) 16:00 – 17:00') + '" maxlength="30" autocomplete="off" aria-label="' + esc(r.name) + ' 승인 수업 시간"></label>' +
            (adult ? '' : '<label class="chk chk--shuttle"><input type="checkbox" data-jr-shuttle="' + esc(r.id) + '"><span>🚌 차량 이용</span></label>') +
          '</div>' +
          '<div class="join-req-actions">' +
            '<button type="button" class="btn btn-green btn-sm" data-jr-approve="' + esc(r.id) + '">✅ 승인</button>' +
            '<button type="button" class="btn btn-ghost btn-sm is-danger" data-jr-reject="' + esc(r.id) + '">❌ 반려</button>' +
          '</div>' +
        '</div>';
      }).join('') +
      ((jr.recent && jr.recent.length) ? '<div class="join-req-recent">최근 처리 · ' + jr.recent.map(function (x) {
        return esc(x.name) + ' ' + (x.status === 'approved' ? '✅ 승인' : '❌ 반려') + (x.reviewed_at ? ' (' + esc(x.reviewed_at) + ')' : '');
      }).join(' · ') + '</div>' : '') +
      '</article>';

    $all('[data-jr-approve]', box).forEach(function (b) {
      b.addEventListener('click', function () { reviewJoinRequest(b.getAttribute('data-jr-approve'), 'approve', b); });
    });
    $all('[data-jr-reject]', box).forEach(function (b) {
      b.addEventListener('click', function () { reviewJoinRequest(b.getAttribute('data-jr-reject'), 'reject', b); });
    });
  }
  function reviewJoinRequest(id, action, btn) {
    var req = ((ADMIN.joinReqs && ADMIN.joinReqs.pending) || []).filter(function (x) { return x.id === id; })[0];
    if (!req) return;
    var card = document.querySelector('#adminJoinReqs .join-req[data-join-req="' + id + '"]');
    var beltEl = card ? card.querySelector('[data-jr-belt]') : null;
    var timeEl = card ? card.querySelector('[data-jr-time]') : null;
    var shEl = card ? card.querySelector('[data-jr-shuttle]') : null;
    var gEl = card ? card.querySelector('[data-jr-gender]') : null;
    var belt = beltEl ? beltEl.value : (req.belt || '무급');
    var time = timeEl ? String(timeEl.value || '').trim() : (req.class_time || '');
    var shuttle = !!(shEl && shEl.checked);
    var gender = gEl ? String(gEl.value || '').trim() : (req.gender || '');
    var msg = action === 'approve'
      ? (req.name + ' 님을 ' + (req.class_name === '성인부' ? '성인부' : '유초등부') + ' 관원으로 승인할까요?\n급수·단수 ' + belt + (gender ? ' · 성별 ' + gender : '') + (time ? ' · 수업 시간 ' + time : '') + (shuttle ? ' · 차량 이용' : '') + '\n승인하면 명부에 바로 등록되고 신청자 카톡 계정에 자동 연결됩니다.')
      : (req.name + ' 님의 가입 신청을 반려할까요?');
    if (typeof window.confirm === 'function' && !window.confirm(msg)) return;
    if (btn) btn.disabled = true;
    rpcCall('instructor_review_join_request', {
      p_pin: ADMIN.pin, p_id: id, p_action: action,
      p_belt: belt, p_class_time: time || null, p_shuttle_use: shuttle, p_gender: gender || null
    }).then(function (data) {
      if (action === 'approve') {
        var stu = data && data.student;
        showToast('✅ ' + req.name + ' 승인 완료 · 명부에 등록됨' + (stu && stu.student_pin ? ' · 간편번호 ' + stu.student_pin : ''));
        return Promise.all([adminRefreshRoster(), loadJoinRequests()]);
      }
      showToast('❌ ' + req.name + ' 가입 신청을 반려했습니다');
      return loadJoinRequests();
    }).catch(function (e) {
      if (btn) btn.disabled = false;
      showToast('처리하지 못했습니다: ' + ((e && e.message) || e));
      loadJoinRequests();
    });
  }

  function normalizeRosterRow(r) {
    var t = r.today || {};
    var st = t.status === 'in' || t.status === 'out' ? t.status : 'none';
    return {
      id: r.id, name: r.name, grade: r.grade || '', clsName: r.class_name || '', classTime: r.class_time || '',
      initial: initialOf(r.name), rank: r.rank || '무급', student_pin: r.student_pin || '',
      parent_name: r.parent_name || '', parent_phone: r.parent_phone || '', student_phone: r.student_phone || '',
      dan_acquired_at: r.dan_acquired_at || '', workshop_count: Number(r.workshop_count || 0), workshop_notes: r.workshop_notes || '',
      shuttle_use: !!r.shuttle_use, shuttle_route: r.shuttle_route || '', shuttle_stop: r.shuttle_stop || '', shuttle_time: r.shuttle_time || '',
      shuttle_days: normalizeShuttleDays(r.shuttle_days),
      shuttle_lat: (r.shuttle_lat != null && r.shuttle_lat !== '' && isFinite(Number(r.shuttle_lat))) ? Number(r.shuttle_lat) : null,
      shuttle_lng: (r.shuttle_lng != null && r.shuttle_lng !== '' && isFinite(Number(r.shuttle_lng))) ? Number(r.shuttle_lng) : null,
      parent_count: Number(r.parent_count || 0),
      gender: (r.gender === '남' || r.gender === '여') ? r.gender : '',
      created_at: r.created_at || '',
      is_active: r.is_active !== false,
      status: r.status || 'active',
      mission_points: r.mission_points || 0, lifetime_points: r.lifetime_points || 0,
      level: r.level || 1, stars: r.stars || 0,
      unlocked: Array.isArray(r.unlocked_gear) ? r.unlocked_gear : ['top'],
      equipped: Object.assign(defaultEquipped(), r.equipped_gear || {}),
      stickerLog: Array.isArray(r.sticker_log) ? r.sticker_log : [],
      levelLog: Array.isArray(r.level_log) ? r.level_log : [],
      today: { status: st, inTime: t.inTime || null, outTime: t.outTime || null }
    };
  }

  function adminRefreshRoster() {
    if (!sb || !ADMIN.pin) return Promise.resolve();
    return rpcCall('instructor_roster', { p_pin: ADMIN.pin }).then(function (data) {
      ADMIN.roster = (data || []).map(normalizeRosterRow);
      if (ui.tab === 'admin' && ADMIN.unlocked) { renderAdminReal(); renderUploadKidOptions(); }
    }).catch(function (e) { showToast('관원 정보를 불러오지 못했습니다: ' + e.message); });
  }

  function shuttleRouteOptions(cur) {
    var list = SHUTTLE_ROUTES.slice();
    if (cur && list.indexOf(cur) < 0) list.push(cur);
    return '<option value="">권역 선택</option>' + list.map(function (r) {
      return '<option value="' + esc(r) + '"' + (cur === r ? ' selected' : '') + '>' + esc(r) + '</option>';
    }).join('');
  }
  // 관장님 명부용: 표준 권역 + ✏️ 직접 입력 (cur 이 비표준이면 '직접 입력' 선택 상태)
  function shuttleRouteOptionsEx(cur) {
    var isCustom = !!cur && SHUTTLE_ROUTES.indexOf(cur) < 0;
    return '<option value="">권역 선택</option>' + SHUTTLE_ROUTES.map(function (r) {
      return '<option value="' + esc(r) + '"' + (!isCustom && cur === r ? ' selected' : '') + '>' + esc(r) + '</option>';
    }).join('') + '<option value="__custom__"' + (isCustom ? ' selected' : '') + '>✏️ 직접 입력</option>';
  }
  function readRouteWithCustom(selectEl, customEl) {
    if (!selectEl) return '';
    if (selectEl.value === '__custom__') return String((customEl && customEl.value) || '').trim();
    return String(selectEl.value || '').trim();
  }
  function setGeoMsg(el, text, isError) {
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || '';
    el.classList.toggle('is-error', !!isError);
    el.classList.toggle('is-ok', !!text && !isError);
  }

  /* ----- 관장님 서브 탭 (출석·명부 / 차량·코스 / 월간 통계 / 공지·앨범 / 관원 등록) ----- */
  function showAdminSec(name) {
    var tabs = $all('#adminSubtabs [data-admin-tab]');
    var secs = $all('#adminBody [data-admin-sec]');
    if (!tabs.length) return;
    if (ADMIN.unlocked && ADMIN.role === 'shuttle') name = 'shuttle';
    ui.adminSec = name || 'attend';
    tabs.forEach(function (b) {
      var on = b.getAttribute('data-admin-tab') === ui.adminSec;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    secs.forEach(function (sec) { sec.hidden = sec.getAttribute('data-admin-sec') !== ui.adminSec; });
    if (ui.adminSec === 'shuttle') {
      setTimeout(function () {
        try { if (ADMIN_SHUTTLE.courseMap) ADMIN_SHUTTLE.courseMap.invalidateSize(); } catch (e) { /* noop */ }
        if ((ADMIN_SHUTTLE.rows || []).length) renderAdminCourse(true);
      }, 80);
    } else if (ui.adminSec === 'stats') {
      loadMonthlyStats(ADMIN.statsMonth || kstTodayIso().slice(0, 7));
    } else if (ui.adminSec === 'dash') {
      renderDirectorDashboard();
      if (ADMIN.unlocked && ADMIN.pin && sb) loadJoinRequests();
    } else if ((ui.adminSec === 'attend' || ui.adminSec === 'roster') && ADMIN.unlocked && ADMIN.pin && sb) {
      loadJoinRequests();
    }
  }
  function bindAdminSubtabs() {
    var box = $('#adminSubtabs');
    if (!box) return;
    $all('[data-admin-tab]', box).forEach(function (b) {
      b.addEventListener('click', function () { showAdminSec(b.getAttribute('data-admin-tab')); });
    });
    var prev = $('#statsPrevBtn'), next = $('#statsNextBtn');
    if (prev) prev.addEventListener('click', function () { shiftStatsMonth(-1); });
    if (next) next.addEventListener('click', function () { shiftStatsMonth(1); });
  }
  function shiftStatsMonth(delta) {
    var cur = ADMIN.statsMonth || kstTodayIso().slice(0, 7);
    var p = cur.split('-');
    var d = new Date(Number(p[0]), Number(p[1]) - 1 + delta, 1);
    ADMIN.statsMonth = d.getFullYear() + '-' + pad(d.getMonth() + 1);
    loadMonthlyStats(ADMIN.statsMonth);
  }
  function loadMonthlyStats(month) {
    if (!sb || !ADMIN.pin) return Promise.resolve();
    var m = month || kstTodayIso().slice(0, 7);
    ADMIN.statsMonth = m;
    var label = $('#statsMonthLabel');
    if (label) label.textContent = m;
    return rpcCall('instructor_monthly_stats', { p_pin: ADMIN.pin, p_month: m }).then(function (st) {
      ADMIN.stats = st || {};
      renderMonthlyStats();
    }).catch(function (e) { showToast('월간 통계를 불러오지 못했습니다: ' + ((e && e.message) || e)); });
  }
  function renderMonthlyStats() {
    var box = $('#adminStatsBody');
    if (!box) return;
    var s = ADMIN.stats || {};
    function row(label, total, child, adult, note) {
      return '<tr><th>' + label + (note ? '<small>' + note + '</small>' : '') + '</th><td>' + total + '</td><td class="is-child">' + child + '</td><td class="is-adult">' + adult + '</td></tr>';
    }
    box.innerHTML =
      '<div class="stats-head-row"><span>📅 <b>' + esc(s.month || ADMIN.statsMonth || '') + '</b> 기준</span><span>🧒 유초등부(아이들) · 🥋 성인부</span></div>' +
      '<table class="stats-table"><thead><tr><th></th><th>전체</th><th>🧒 유초등부</th><th>🥋 성인부</th></tr></thead><tbody>' +
        row('재원(활성) 관원', s.active_total || 0, s.active_children || 0, s.active_adult || 0, '지금 활동 중') +
        row('휴원 관원', s.inactive_total || 0, s.inactive_children || 0, s.inactive_adult || 0, '⏸️ 휴원 처리') +
        row('이번 달 신규 등록', s.new_total || 0, s.new_children || 0, s.new_adult || 0, '등록일 기준') +
        row('이번 달 출석(연인원)', s.att_total || 0, s.att_children || 0, s.att_adult || 0, '출석 건수 합계') +
        row('출석한 관원 수', s.att_people_total || 0, s.att_people_children || 0, s.att_people_adult || 0, '한 달에 한 번 이상') +
      '</tbody></table>' +
      '<div class="stats-extra"><span>🚌 차량 이용 관원 <b>' + (s.shuttle_children || 0) + '명</b> <small>(유초등부)</small></span></div>';
  }
  /* ----- 관장님 모드: 오늘 출석 · 관원 명부 공통 도우미 ----- */
  function adminActiveRoster() { return (ADMIN.roster || []).filter(function (s) { return s.is_active !== false; }); }
  function adminInactiveRoster() { return (ADMIN.roster || []).filter(function (s) { return s.is_active === false; }); }
  function adminNameCmp(a, b) { return String(a.name || '').localeCompare(String(b.name || ''), 'ko'); }
  function adminTimeSort(t) {
    var m = /(\d{1,2})\s*:\s*(\d{2})/.exec(String(t || ''));
    if (!m) return 99999;
    return Number(m[1]) * 60 + Number(m[2]);
  }
  function adminTimeLabel(t) {
    var s = String(t || '').trim();
    if (!s) return '시간 미지정';
    var min = adminTimeSort(s);
    for (var i = 0; i < SHUTTLE_CLASS_TIMES.length; i++) {
      if (adminTimeSort(SHUTTLE_CLASS_TIMES[i].value) === min) return SHUTTLE_CLASS_TIMES[i].label.replace(' - ', ' – ');
    }
    return s;
  }
  function adminGenderBadge(g) {
    if (g !== '남' && g !== '여') return '';
    return '<span class="gender-badge ' + (g === '남' ? 'is-m' : 'is-f') + '">' + (g === '남' ? '♂ 남' : '♀ 여') + '</span>';
  }
  function adminGenderMini(g) {
    if (g !== '남' && g !== '여') return '';
    return '<span class="gender-mini ' + (g === '남' ? 'is-m' : 'is-f') + '">' + g + '</span>';
  }
  function adminAttBadge(status) {
    return status === 'in' ? '<span class="status-badge in">수련 중</span>' :
           status === 'out' ? '<span class="status-badge out">하원 완료</span>' :
           '<span class="status-badge none">등원 전</span>';
  }
  function adminAttActions(status, id) {
    if (status === 'none') {
      return { main: '<button type="button" class="btn btn-navy" data-act="in" data-kid="' + id + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 4.5 20 12l-7 7.5"/><path d="M4 12h15"/></svg>등원 처리</button>', undo: '' };
    }
    if (status === 'in') {
      return { main: '<button type="button" class="btn btn-green" data-act="out" data-kid="' + id + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>하원 처리</button>',
        undo: '<button type="button" class="btn btn-ghost btn-sm" data-act="undo-in" data-kid="' + id + '">등원 취소</button>' };
    }
    return { main: '<button type="button" class="btn btn-outline-navy" data-act="undo-out" data-kid="' + id + '">하원 취소</button>',
      undo: '<button type="button" class="btn btn-ghost btn-sm" data-act="reset-kid" data-kid="' + id + '">처음으로</button>' };
  }
  function attendCardHTML(s) {
    var id = s.id;
    var a = s.today || { status: 'none', inTime: null, outTime: null };
    var adult = isAdultFields(s.clsName, s.grade);
    var sub = (adult ? '🥋 성인부' : '🧒 유초등부') + (adult || !s.grade ? '' : ' · ' + esc(s.grade)) + ' · ⏰ ' + esc(s.classTime || '수업 시간 미입력');
    var act = adminAttActions(a.status, id);
    return '<article class="roster-card attend-card' + (a.status === 'in' ? ' is-in' : a.status === 'out' ? ' is-out' : '') + '" data-kid="' + id + '">' +
      '<div class="roster-head">' +
        '<span class="roster-avatar">' + esc(s.initial) + '</span>' +
        '<span class="roster-info"><strong>' + rankBadgeHTML(s.rank, 'is-sm') + '<span>' + esc(s.name) + '</span>' + adminGenderMini(s.gender) + '</strong><small>' + sub + '</small></span>' +
        adminAttBadge(a.status) +
      '</div>' +
      '<div class="roster-times">' +
        '<span>등원 <b>' + (a.inTime || '–') + '</b></span>' +
        '<span>하원 <b>' + (a.outTime || '–') + '</b></span>' +
      '</div>' +
      '<div class="roster-actions attend-actions">' +
        act.main +
        '<button type="button" class="btn btn-gold attend-sticker" data-att-give="' + id + '" aria-label="' + esc(s.name) + ' 칭찬 스티커 +1"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.2 1 5.9L12 17l-5.2 2.8 1-5.9L3.5 9.7l5.9-.8Z"/></svg>칭찬 +1</button>' +
      '</div>' +
      (act.undo ? '<div class="attend-undo">' + act.undo + '</div>' : '') +
    '</article>';
  }
  function syncAttendControls() {
    $all('#attendClassChips [data-att-class]').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-att-class') === ui.attendClass); });
    $all('#attendStatusChips [data-att-status]').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-att-status') === ui.attendStatus); });
    $all('.af-seg [data-att-view]').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-att-view') === ui.attendView); });
  }
  function renderAttendSection(list) {
    list = list || adminActiveRoster();
    var counts = { none: 0, in: 0, out: 0 };
    list.forEach(function (s) { var st = (s.today && s.today.status) || 'none'; if (counts[st] != null) counts[st]++; });
    var sumEl = $('#adminSummary');
    if (sumEl) sumEl.innerHTML =
      '<div class="summary-tile"><strong>' + counts.none + '</strong><span>등원 전</span></div>' +
      '<div class="summary-tile t-in"><strong>' + counts.in + '</strong><span>수련 중</span></div>' +
      '<div class="summary-tile t-out"><strong>' + counts.out + '</strong><span>하원 완료</span></div>';
    syncAttendControls();
    var box = $('#attendList');
    if (!box) return;
    var q = String(ui.attendQuery || '').trim().toLowerCase();
    var rows = list.filter(function (s) {
      var adult = isAdultFields(s.clsName, s.grade);
      if (ui.attendClass === '유초등부' && adult) return false;
      if (ui.attendClass === '성인부' && !adult) return false;
      var st = (s.today && s.today.status) || 'none';
      if (ui.attendStatus !== '전체' && st !== ui.attendStatus) return false;
      if (q && String(s.name || '').toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    if (!rows.length) {
      box.innerHTML = '<div class="log-empty">' + (list.length ? '조건에 맞는 관원이 없습니다. 검색어나 필터를 바꿔 보세요.' : '활성 관원이 없습니다. <b>➕ 관원 등록</b>에서 새 관원을 등록해 주세요.') + '</div>';
      return;
    }
    var html = '';
    if (ui.attendView === 'name') {
      html = '<div class="roster attend-cards">' + rows.slice().sort(adminNameCmp).map(attendCardHTML).join('') + '</div>';
    } else {
      var groups = {}, order = [], labelOf = {};
      rows.forEach(function (s) {
        var min = adminTimeSort(s.classTime);
        var key = String(min);
        if (!groups[key]) { groups[key] = []; order.push(key); labelOf[key] = min === 99999 ? '' : String(s.classTime || '').trim(); }
        groups[key].push(s);
      });
      order.sort(function (a, b) { return Number(a) - Number(b); });
      html = order.map(function (k) {
        var arr = groups[k].slice().sort(adminNameCmp);
        return '<section class="attend-group">' +
          '<div class="attend-group-head"><span class="agh-time">🕐 ' + esc(adminTimeLabel(labelOf[k])) + '</span><span class="agh-cnt">' + arr.length + '명</span></div>' +
          '<div class="roster attend-cards">' + arr.map(attendCardHTML).join('') + '</div>' +
        '</section>';
      }).join('');
    }
    box.innerHTML = html;
    $all('[data-act]', box).forEach(function (b) {
      b.addEventListener('click', function () { adminAction(b.getAttribute('data-act'), b.getAttribute('data-kid')); });
    });
    $all('[data-att-give]', box).forEach(function (b) {
      b.addEventListener('click', function () { giveSticker(b.getAttribute('data-att-give'), PRAISE_REASONS[0]); });
    });
  }
  function syncRosterControls() {
    $all('#rosterClassChips [data-roster-class]').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-roster-class') === ui.rosterClass); });
    $all('#rosterGenderChips [data-roster-gender]').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-roster-gender') === ui.rosterGender); });
    var sortEl = $('#rosterSort'); if (sortEl) sortEl.value = ui.rosterSort;
  }
  function rosterSortCmp(sort) {
    var rankIdx = function (r) { var i = RANK_OPTIONS.indexOf(r); return i < 0 ? -1 : i; };
    var power = function (s) { return combatPowerCalc(s.lifetime_points, (s.unlocked || []).length, s.level, s.rank); };
    var gOrd = function (g, first) { if (g === '남') return first === 0 ? 0 : 1; if (g === '여') return first === 0 ? 1 : 0; return 2; };
    switch (sort) {
      case 'name-desc': return function (a, b) { return adminNameCmp(b, a); };
      case 'recent': return function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')) || adminNameCmp(a, b); };
      case 'rank': return function (a, b) { return rankIdx(b.rank) - rankIdx(a.rank) || adminNameCmp(a, b); };
      case 'power': return function (a, b) { return power(b) - power(a) || adminNameCmp(a, b); };
      case 'time': return function (a, b) { return adminTimeSort(a.classTime) - adminTimeSort(b.classTime) || adminNameCmp(a, b); };
      case 'class-child': return function (a, b) { return (isAdultFields(a.clsName, a.grade) ? 1 : 0) - (isAdultFields(b.clsName, b.grade) ? 1 : 0) || adminNameCmp(a, b); };
      case 'class-adult': return function (a, b) { return (isAdultFields(b.clsName, b.grade) ? 1 : 0) - (isAdultFields(a.clsName, a.grade) ? 1 : 0) || adminNameCmp(a, b); };
      case 'gender-mf': return function (a, b) { return gOrd(a.gender, 0) - gOrd(b.gender, 0) || adminNameCmp(a, b); };
      case 'gender-fm': return function (a, b) { return gOrd(a.gender, 1) - gOrd(b.gender, 1) || adminNameCmp(a, b); };
      default: return adminNameCmp;
    }
  }
  function rosterFiltered(list) {
    var q = String(ui.rosterQuery || '').trim().toLowerCase();
    var qd = q.replace(/\D/g, '');
    return list.filter(function (s) {
      var adult = isAdultFields(s.clsName, s.grade);
      if (ui.rosterClass === '유초등부' && adult) return false;
      if (ui.rosterClass === '성인부' && !adult) return false;
      if (ui.rosterClass === '차량' && !s.shuttle_use) return false;
      if (ui.rosterGender !== '전체' && (s.gender || '') !== ui.rosterGender) return false;
      if (q) {
        var hay = [s.name, s.clsName, s.grade, phoneFmt(s.parent_phone || ''), phoneFmt(s.student_phone || '')].join(' ').toLowerCase();
        var hit = hay.indexOf(q) >= 0;
        if (!hit && qd.length >= 2) {
          hit = phoneDigits(s.parent_phone).indexOf(qd) >= 0 || phoneDigits(s.student_phone).indexOf(qd) >= 0;
        }
        if (!hit) return false;
      }
      return true;
    });
  }
  function saveStudentGender(kidId, gender) {
    var rs = (ADMIN.roster || []).filter(function (x) { return x.id === kidId; })[0];
    if (!rs) return;
    if (gender !== '남' && gender !== '여') return;
    if ((rs.gender || '') === gender) { showToast(rs.name + ' 성별은 이미 ' + gender + '로 저장되어 있습니다'); return; }
    rpcCall('instructor_update_student', { p_pin: ADMIN.pin, p_student_id: kidId, p_patch: {}, p_gender: gender })
      .then(function () {
        showToast(rs.name + ' 성별 저장 · ' + gender);
        return adminRefreshRoster();
      })
      .catch(function (e) { showToast(e.message); adminRefreshRoster(); });
  }
  function bindAdminFilters() {
    var aq = $('#attendSearch');
    if (aq) aq.addEventListener('input', function () { ui.attendQuery = aq.value; renderAttendSection(); });
    $all('#attendClassChips [data-att-class]').forEach(function (b) {
      b.addEventListener('click', function () { ui.attendClass = b.getAttribute('data-att-class'); renderAttendSection(); });
    });
    $all('#attendStatusChips [data-att-status]').forEach(function (b) {
      b.addEventListener('click', function () { ui.attendStatus = b.getAttribute('data-att-status'); renderAttendSection(); });
    });
    $all('.af-seg [data-att-view]').forEach(function (b) {
      b.addEventListener('click', function () { ui.attendView = b.getAttribute('data-att-view'); renderAttendSection(); });
    });
    var rq = $('#rosterSearch');
    if (rq) rq.addEventListener('input', function () { ui.rosterQuery = rq.value; renderRosterSection(); });
    $all('#rosterClassChips [data-roster-class]').forEach(function (b) {
      b.addEventListener('click', function () { ui.rosterClass = b.getAttribute('data-roster-class'); renderRosterSection(); });
    });
    $all('#rosterGenderChips [data-roster-gender]').forEach(function (b) {
      b.addEventListener('click', function () { ui.rosterGender = b.getAttribute('data-roster-gender'); renderRosterSection(); });
    });
    var rs = $('#rosterSort');
    if (rs) rs.addEventListener('change', function () { ui.rosterSort = rs.value; renderRosterSection(); });
  }
  /* =============== 관장님(이진성) 로그인 직행 · 대시보드 (2026-12-29) =============== */
  function directorName() { return ADMIN.name || DIRECTOR_NAME; }
  function isDirectorMode() { return ADMIN.unlocked && ADMIN.role === 'director'; }
  function updateDirectorSwitchUI() {
    var ret = $('#directorReturnBtn');
    if (ret) ret.hidden = !(isDirectorMode() && ui.tab !== 'admin');
  }
  // 카카오 세션이 바인딩된 관장님 계정(auth.uid = app_settings.director_user_id)인지 확인 → 바로 대시보드
  function checkDirectorSession() {
    if (!sb || !authSession) return Promise.resolve();
    return rpcCall('director_session_login', {}).then(function (data) {
      ADMIN.directorBound = !!(data && data.bound);
      if (data && data.ok) {
        var wasBound = ADMIN.sessionBound;
        ADMIN.sessionBound = true;
        ADMIN.name = data.name || DIRECTOR_NAME;
        if (!wasBound) {
          if (!(ADMIN.unlocked && ADMIN.role === 'shuttle')) enterDirectorMode({ session: true, name: ADMIN.name });
        } else if (ADMIN.unlocked && ADMIN.pin === DIRECTOR_SESSION_PIN && ui.tab === 'admin' && ui.adminSec === 'dash') {
          renderDirectorDashboard();
        }
      } else {
        ADMIN.sessionBound = false;
      }
      setAuthUI();
      updateDirectorSwitchUI();
    }).catch(function () { /* 다음 기회에 다시 */ });
  }
  function enterDirectorMode(opts) {
    opts = opts || {};
    ADMIN.unlocked = true;
    ADMIN.role = 'director';
    if (opts.session) { ADMIN.pin = DIRECTOR_SESSION_PIN; ADMIN.sessionBound = true; }
    else if (opts.pin) { ADMIN.pin = opts.pin; }
    if (opts.name) ADMIN.name = opts.name;
    ui.adminSec = 'dash';
    if (opts.goTab !== false) switchTab('admin'); else renderAdmin();
    updateDirectorSwitchUI();
    if (sb && ADMIN.pin) {
      Promise.all([adminRefreshRoster(), loadInquiries(), loadJoinRequests()]).then(function () {
        renderUploadKidOptions();
        if (ui.tab === 'admin' && ui.adminSec === 'dash') renderDirectorDashboard();
      });
    }
    setAuthUI();
  }
  function applyDirectorPinSession() {
    stopPinPolling();
    ADMIN.sessionBound = false;
    enterDirectorMode({ pin: (PIN_SESSION && PIN_SESSION.pin) || '', name: DIRECTOR_NAME });
    startPinPolling();
  }
  function restoreDirectorPinMode() {
    if (!PIN_SESSION || !PIN_SESSION.director) return;
    applyDirectorPinSession();
  }
  // (아직 관장님 계정이 바인딩되지 않았을 때만) 관장님 PIN을 통과한 카카오 계정을 관장님 계정으로 연결
  function maybeBindDirectorAccount(pin) {
    if (!authSession || ADMIN.sessionBound) return;
    if (ADMIN.directorBound === true) return;
    var msg = '이 카카오 계정을 이진성 관장님 계정으로 연결할까요?\n연결하면 다음부터 카카오 로그인만으로 관장님 대시보드가 바로 열립니다.';
    if (typeof window.confirm !== 'function' || !window.confirm(msg)) return;
    rpcCall('director_bind_account', { p_pin: pin }).then(function (res) {
      if (res && res.ok) {
        ADMIN.directorBound = true; ADMIN.sessionBound = true; ADMIN.name = DIRECTOR_NAME;
        showToast('✅ 이 카카오 계정을 이진성 관장님 계정으로 연결했습니다 · 다음부터 바로 대시보드');
        checkDirectorSession();
      } else if (res && res.reason === 'already_bound') {
        ADMIN.directorBound = true;
        showToast('이미 다른 카카오 계정에 관장님 계정이 연결되어 있어요');
      } else {
        showToast('카카오 계정을 연결하지 못했습니다');
      }
    }).catch(function (e) { showToast('연결하지 못했습니다: ' + ((e && e.message) || e)); });
  }
  // 수업 시간 문자열 → 부(1~4부) 판별 (차량 코스의 rowClassSlot 과 같은 규칙)
  function dashSlotOfClassTime(ct) {
    var t = hhmmFromText(ct);
    if (!t) return null;
    var tm = hhmmToMin(t);
    for (var i = 0; i < SHUTTLE_ARRIVE_SLOTS.length; i++) if (SHUTTLE_ARRIVE_SLOTS[i].start === t) return SHUTTLE_ARRIVE_SLOTS[i].value;
    for (var j = 0; j < SHUTTLE_ARRIVE_SLOTS.length; j++) {
      var s = SHUTTLE_ARRIVE_SLOTS[j];
      if (tm >= hhmmToMin(s.start) && tm < hhmmToMin(s.end)) return s.value;
    }
    var best = null, bd = Infinity;
    SHUTTLE_ARRIVE_SLOTS.forEach(function (s) { var d = Math.abs(hhmmToMin(s.start) - tm); if (d < bd) { bd = d; best = s; } });
    return (best && bd <= 90) ? best.value : null;
  }
  function renderDirectorDashboard() {
    var root = $('#dashRoot');
    if (!root) return;
    var roster = adminActiveRoster();
    var total = roster.length, childN = 0, adultN = 0, inN = 0, outN = 0, noneN = 0;
    roster.forEach(function (s) {
      if (isAdultFields(s.clsName, s.grade)) adultN++; else childN++;
      var st = (s.today && s.today.status) || 'none';
      if (st === 'in') inN++; else if (st === 'out') outN++; else noneN++;
    });
    var attN = inN + outN;
    var attPct = total ? Math.round(attN / total * 100) : 0;

    var joinPend = (ADMIN.joinReqs && ADMIN.joinReqs.pending) ? ADMIN.joinReqs.pending : [];
    var sreqs = (ADMIN_SHUTTLE.reqs || []).filter(function (r) { return r.status === 'pending'; });
    var inqNew = (ADMIN.inquiries || []).filter(function (q) { return q.status === 'new'; });
    var todoN = joinPend.length + sreqs.length + inqNew.length;

    var rows = ADMIN_SHUTTLE.rows || [];
    var rides = rows.filter(rowRidesToday).length;
    var inCourse = rows.filter(function (r) { return r.stop_order != null; }).length;
    var outCourse = rows.filter(function (r) { return r.out_stop_order != null; }).length;
    var live = ADMIN_SHUTTLE.live;
    var running = !!(live && live.is_running) || !!ADMIN_SHUTTLE.tracking;

    var now = todayDate();
    var dateLabel = (now.getMonth() + 1) + '월 ' + now.getDate() + '일 ' + WEEK[now.getDay()] + '요일 · 오늘';

    var kpi =
      '<button type="button" class="dash-kpi kpi-attend" data-dash-go="attend">' +
        '<span class="dk-top"><i>📋</i>오늘 출석<em>›</em></span>' +
        '<strong>' + attN + '<small> / ' + total + '명</small></strong>' +
        '<div class="dk-bar"><i style="width:' + attPct + '%"></i></div>' +
        '<p>수련 중 ' + inN + ' · 하원 완료 ' + outN + ' · 등원 전 ' + noneN + '</p>' +
      '</button>' +
      '<button type="button" class="dash-kpi kpi-todo' + (todoN ? ' is-alert' : '') + '" data-dash-go="todo">' +
        '<span class="dk-top"><i>🔔</i>처리 대기<em>›</em></span>' +
        '<strong>' + todoN + '<small>건</small></strong>' +
        '<p>' + (todoN ? ('가입 ' + joinPend.length + ' · 차량 ' + sreqs.length + ' · 문의 ' + inqNew.length) : '대기 중인 요청 없음') + '</p>' +
      '</button>' +
      '<button type="button" class="dash-kpi kpi-shuttle" data-dash-go="shuttle">' +
        '<span class="dk-top"><i>🚌</i>오늘 차량<em>›</em></span>' +
        '<strong>' + rides + '<small>명 탑승 예정</small></strong>' +
        '<p' + (running ? ' class="is-run"' : '') + '>' + (running ? '🟢 운행 중' : '운행 대기') + (rows.length ? ' · 등원 ' + inCourse + ' · 하원 ' + outCourse : ' · 차량 이용 관원 없음') + '</p>' +
      '</button>' +
      '<button type="button" class="dash-kpi kpi-roster" data-dash-go="roster">' +
        '<span class="dk-top"><i>👥</i>전체 관원<em>›</em></span>' +
        '<strong>' + total + '<small>명</small></strong>' +
        '<p>🧒 유초등부 ' + childN + ' · 🥋 성인부 ' + adultN + '</p>' +
      '</button>';

    var todoHtml;
    if (!todoN) {
      todoHtml = '<div class="dash-empty">지금 대기 중인 요청이 없어요</div>';
    } else {
      var items = [];
      joinPend.forEach(function (r) {
        items.push('<div class="dash-todo-item">' +
          '<span class="dti-ic">🆕</span>' +
          '<div class="dti-body"><strong>' + esc(r.name) + ' <em>' + (r.class_name === '성인부' ? '🥋 성인부' : '🧒 유초등부') + '</em></strong>' +
            '<small>신규 관원 가입 승인 대기' + (r.belt ? ' · ' + esc(r.belt) : '') + (r.phone ? ' · ' + esc(phoneFmt(r.phone)) : '') + '</small></div>' +
          '<button type="button" class="btn btn-navy btn-sm" data-dash-join-go="' + esc(r.id) + '">승인 화면으로 →</button>' +
        '</div>');
      });
      sreqs.forEach(function (r) {
        items.push('<div class="dash-todo-item">' +
          '<span class="dti-ic">🚌</span>' +
          '<div class="dti-body"><strong>' + esc(r.student_name) + ' <em>차량 변경</em></strong>' +
            '<small>' + esc(shuttleReqSummary(r)) + (r.is_permanent ? ' · 고정' : ' · 오늘만') + '</small></div>' +
          '<div class="dti-acts"><button type="button" class="btn btn-green btn-sm" data-dash-req-approve="' + esc(r.id) + '">승인</button>' +
            '<button type="button" class="btn btn-ghost btn-sm" data-dash-req-reject="' + esc(r.id) + '">반려</button></div>' +
        '</div>');
      });
      inqNew.forEach(function (q) {
        items.push('<div class="dash-todo-item">' +
          '<span class="dti-ic">💬</span>' +
          '<div class="dti-body"><strong>' + esc(q.name) + ' <em>학부모 문의</em></strong>' +
            '<small>' + esc(q.createdAt || '') + (q.phone ? ' · ' + esc(q.phone) : '') + (q.message ? ' · ' + esc(String(q.message).slice(0, 50)) : '') + '</small></div>' +
          '<div class="dti-acts"><button type="button" class="btn btn-ghost btn-sm" data-dash-inq="' + esc(q.id) + '">연락 완료</button></div>' +
        '</div>');
      });
      todoHtml = '<div class="dash-todo-list">' + items.join('') + '</div>';
    }

    var slotsHtml = SHUTTLE_ARRIVE_SLOTS.map(function (sl) {
      var tot = 0, inn = 0, outt = 0, ride = 0;
      roster.forEach(function (s) {
        if (dashSlotOfClassTime(s.classTime) !== sl.value) return;
        tot++;
        var st = (s.today && s.today.status) || 'none';
        if (st === 'in') inn++; else if (st === 'out') outt++;
      });
      rows.forEach(function (r) { if (rowClassSlot(r) === sl.value && rowRidesToday(r)) ride++; });
      var att = inn + outt;
      return '<div class="dash-part' + (tot ? '' : ' is-empty') + '">' +
        '<div class="dash-part-head"><strong>' + esc(sl.label) + '</strong><span class="dash-part-cnt">관원 ' + tot + '명</span></div>' +
        '<div class="dash-part-nums">' +
          '<span class="dp-att">출석 <b>' + att + '</b><small>/' + tot + '</small></span>' +
          '<span class="dp-in">수련 중 <b>' + inn + '</b></span>' +
          '<span class="dp-out">하원 <b>' + outt + '</b></span>' +
          '<span class="dp-ride">🚌 <b>' + ride + '</b></span>' +
        '</div>' +
      '</div>';
    }).join('');

    var todayIso = kstTodayIso();
    var evs = (EVENTS || []).filter(function (ev) { return ev && ev.date && evUpcoming(ev, todayIso); })
      .sort(function (a, b) { return a.date < b.date ? -1 : 1; }).slice(0, 2);
    var nts = (NOTICES || []).slice(0, 2);
    var sn = [];
    evs.forEach(function (ev) {
      var dd = evDday(ev);
      sn.push('<div class="dash-sn-item"><span class="dsn-date' + (evIsRange(ev) ? ' is-range' : '') + '">' + esc(evRangeText(ev)) + '</span>' +
        '<span class="dsn-chip">' + esc(EV_TYPE_LABEL[ev.type] || '일정') + '</span>' +
        '<strong>' + esc(ev.title) + '</strong><em class="dsn-dday' + (dd === '진행 중' ? ' is-live' : '') + '">' + esc(dd) + '</em></div>');
    });
    nts.forEach(function (n) {
      sn.push('<div class="dash-sn-item"><span class="dsn-date">' + esc(n.date || '공지') + '</span>' +
        '<span class="dsn-chip is-notice">' + esc(n.tag || '공지') + '</span>' +
        '<strong>' + esc(n.title) + '</strong></div>');
    });
    if (!sn.length) sn.push('<div class="dash-empty">등록된 일정·공지가 없어요</div>');

    root.innerHTML =
      '<div class="dash">' +
        '<section class="dash-hero">' +
          '<div class="dash-hero-top">' +
            '<div class="dash-hero-id">' +
              '<span class="dash-seal" aria-hidden="true">珍</span>' +
              '<div><p class="dash-eyebrow">DIRECTOR DASHBOARD</p>' +
                '<h2><b>' + esc(directorName()) + '</b> 관장님</h2>' +
                '<small>' + esc(dateLabel) + '</small></div>' +
            '</div>' +
            '<button type="button" class="dash-switch-btn" id="dashParentBtn">학부모·관원 화면 보기</button>' +
          '</div>' +
          '<div class="dash-quick">' +
            '<button type="button" class="dash-quick-btn" data-dash-focus="uploadForm"><span>📸</span><b>수련앨범 올리기</b></button>' +
            '<button type="button" class="dash-quick-btn" data-dash-focus="addNoticeForm"><span>📢</span><b>공지·일정 등록</b></button>' +
            '<button type="button" class="dash-quick-btn' + (running ? ' is-on' : '') + '" id="dashShuttleStart"><span>🚌</span><b>' + (running ? '차량 운행 종료' : '차량 운행 시작') + '</b></button>' +
          '</div>' +
        '</section>' +
        '<section class="dash-kpi-grid" aria-label="한눈에 보는 요약">' + kpi + '</section>' +
        '<section class="dash-card" id="dashTodo">' +
          '<div class="dash-card-head"><h3>✅ 오늘 바로 처리할 일</h3><span class="dash-card-n' + (todoN ? ' is-alert' : '') + '">' + (todoN ? '대기 ' + todoN + '건' : '0건') + '</span></div>' +
          todoHtml +
        '</section>' +
        '<section class="dash-card">' +
          '<div class="dash-card-head"><h3>🕐 부별 오늘 현황</h3><span class="dash-card-n">1부 16:00 · 2부 17:00 · 3부 18:00 · 4부 19:30</span></div>' +
          '<div class="dash-parts">' + slotsHtml + '</div>' +
        '</section>' +
        '<section class="dash-card">' +
          '<div class="dash-card-head"><h3>📢 다가오는 일정 · 공지</h3></div>' +
          '<div class="dash-sn-list">' + sn.join('') + '</div>' +
        '</section>' +
      '</div>';

    $all('[data-dash-go]', root).forEach(function (b) {
      b.addEventListener('click', function () {
        var go = b.getAttribute('data-dash-go');
        if (go === 'todo') {
          var t = $('#dashTodo');
          if (t && t.scrollIntoView) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
        showAdminSec(go);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });
    $all('[data-dash-focus]', root).forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-dash-focus');
        showAdminSec('content');
        setTimeout(function () {
          var el = document.getElementById(id);
          if (!el) return;
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          var f = el.querySelector('input, textarea, select');
          if (f) { try { f.focus({ preventScroll: true }); } catch (e) { /* noop */ } }
        }, 90);
      });
    });
    var pbtn = $('#dashParentBtn', root);
    if (pbtn) pbtn.addEventListener('click', function () { switchTab('home'); });
    var sbtn = $('#dashShuttleStart', root);
    if (sbtn) sbtn.addEventListener('click', function () {
      if (running) stopShuttleTracking(); else startShuttleTracking();
      setTimeout(renderDirectorDashboard, 150);
    });
    $all('[data-dash-join-go]', root).forEach(function (b) {
      b.addEventListener('click', function () {
        showAdminSec('attend');
        setTimeout(function () {
          var el = $('#adminJoinReqs');
          if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 90);
      });
    });
    $all('[data-dash-req-approve]', root).forEach(function (b) {
      b.addEventListener('click', function () { resolveShuttleRequest(b.getAttribute('data-dash-req-approve'), true, b); });
    });
    $all('[data-dash-req-reject]', root).forEach(function (b) {
      b.addEventListener('click', function () { resolveShuttleRequest(b.getAttribute('data-dash-req-reject'), false, b); });
    });
    $all('[data-dash-inq]', root).forEach(function (b) {
      b.addEventListener('click', function () {
        rpcCall('instructor_set_inquiry_status', { p_pin: ADMIN.pin, p_id: Number(b.getAttribute('data-dash-inq')), p_status: 'contacted' })
          .then(function () { showToast('💬 문의를 연락 완료로 표시했습니다'); return loadInquiries(); })
          .catch(function (e) { showToast((e && e.message) || '처리하지 못했습니다'); });
      });
    });
  }

  function renderAdminReal() {
    var now = todayDate();
    $('#adminTodayLabel').textContent = (now.getMonth() + 1) + '월 ' + now.getDate() + '일 (' + WEEK[now.getDay()] + ')';
    var resetBtn = $('#resetAttendanceBtn');
    if (resetBtn) resetBtn.hidden = true;
    var list = adminActiveRoster();
    var inactiveList = adminInactiveRoster();
    var adultDanCount = list.filter(function (s) {
      return String(s.clsName || '').indexOf('성인') >= 0 && /단/.test(s.rank || '') && (s.status || 'active') === 'active';
    }).length;
    var apcEl = $('#adultPushCount');
    if (apcEl) apcEl.textContent = adultDanCount ? '대상 ' + adultDanCount + '명' : '대상 없음';
    renderAttendSection(list);
    renderRosterSection(list, inactiveList);
    renderAdminJoinReqs();
    renderAdminNoticeManage();
    loadInstructorShuttle();
    if (ui.tab === 'admin' && ui.adminSec === 'dash') renderDirectorDashboard();
  }
  function renderRosterSection(list, inactiveList) {
    list = list || adminActiveRoster();
    inactiveList = inactiveList || adminInactiveRoster();
    var roster = $('#adminRoster');
    if (!roster) return;
    syncRosterControls();
    var filtered = rosterFiltered(list).slice().sort(rosterSortCmp(ui.rosterSort));
    var cntEl = $('#rosterCount');
    var sortEl = $('#rosterSort');
    var sortTxt = sortEl && sortEl.options[sortEl.selectedIndex] ? sortEl.options[sortEl.selectedIndex].text : '';
    if (cntEl) cntEl.innerHTML = '전체 <b>' + list.length + '명</b> 중 <b>' + filtered.length + '명</b> 표시' + (sortTxt ? ' · ' + esc(sortTxt) : '');
    var activeHtml = filtered.length ? filtered.map(function (s) {
      var id = s.id;
      var a = s.today || { status: 'none', inTime: null, outTime: null };
      var badge = a.status === 'in' ? '<span class="status-badge in">수련 중</span>' :
                  a.status === 'out' ? '<span class="status-badge out">하원 완료</span>' :
                  '<span class="status-badge none">등원 전</span>';
      var actions = '';
      if (a.status === 'none') {
        actions = '<button type="button" class="btn btn-navy" data-act="in" data-kid="' + id + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 4.5 20 12l-7 7.5"/><path d="M4 12h15"/></svg>등원 처리</button>';
      } else if (a.status === 'in') {
        actions = '<button type="button" class="btn btn-green" data-act="out" data-kid="' + id + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>하원 처리</button>' +
                  '<button type="button" class="btn btn-ghost btn-sm" data-act="undo-in" data-kid="' + id + '">등원 취소</button>';
      } else {
        actions = '<button type="button" class="btn btn-outline-navy" data-act="undo-out" data-kid="' + id + '">하원 취소</button>' +
                  '<button type="button" class="btn btn-ghost btn-sm" data-act="reset-kid" data-kid="' + id + '">처음으로</button>';
      }
      var rankOpts = RANK_OPTIONS.map(function (r) {
        return '<option value="' + r + '"' + (s.rank === r ? ' selected' : '') + '>' + r + '</option>';
      }).join('');
      var reasonOpts = PRAISE_REASONS.map(function (r) {
        return '<option value="' + r + '"' + (ui.reason[id] === r ? ' selected' : '') + '>' + r + '</option>';
      }).join('');
      var adultRow = isAdultFields(s.clsName, s.grade);
      var parentTxt = s.parent_count > 0 ? (' · 학부모 연동 ' + s.parent_count + '명') : '';
      var rowSub = (adultRow ? ('성인부 · ' + esc(s.rank) + ' · 관원 화면 연동') : (esc(s.clsName) + ' · ' + esc(s.grade) + ' · 학부모 화면 연동')) + parentTxt;
      var parentLabelTxt = adultRow ? '보호자/비상' : '학부모';
      var studentLabelTxt = adultRow ? '관원(본인)' : '아이';
      var pDigits = phoneDigits(s.parent_phone), sDigits = phoneDigits(s.student_phone);
      var contactLinks = (pDigits
          ? '<a class="rc-call" href="tel:' + esc(pDigits) + '">📞 ' + parentLabelTxt + ' ' + esc(phoneFmt(s.parent_phone)) + '</a>'
          : '<span class="rc-none">' + parentLabelTxt + ' 연락처 없음</span>') +
        (sDigits ? '<a class="rc-call is-student" href="tel:' + esc(sDigits) + '">📞 ' + studentLabelTxt + ' ' + esc(phoneFmt(s.student_phone)) + '</a>' : '');
      var contactBlock = '<div class="roster-contact">' +
        '<div class="rc-links">' + contactLinks + '</div>' +
        '<div class="rc-edit">' +
          '<label><span>' + parentLabelTxt + '</span><input type="tel" inputmode="tel" data-rc-parent="' + id + '" value="' + esc(s.parent_phone || '') + '" placeholder="010-0000-0000" maxlength="20" aria-label="' + esc(s.name) + ' ' + parentLabelTxt + ' 연락처"></label>' +
          '<label><span>' + studentLabelTxt + '</span><input type="tel" inputmode="tel" data-rc-student="' + id + '" value="' + esc(s.student_phone || '') + '" placeholder="010-0000-0000" maxlength="20" aria-label="' + esc(s.name) + ' ' + studentLabelTxt + ' 연락처"></label>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-rc-save="' + id + '">연락처 저장</button>' +
        '</div>' +
      '</div>';
      var danBlock = '';
      if (adultRow && danNumOf(s.rank)) {
        var dst = computeDanStatus(s.rank, s.dan_acquired_at, s.workshop_count);
        var danCountOpts = [0, 1, 2, 3, 4].map(function (n) {
          return '<option value="' + n + '"' + (Number(s.workshop_count || 0) === n ? ' selected' : '') + '>' + n + '회</option>';
        }).join('');
        var danBadge = dst.maxed ? '최고 단수'
          : (dst.ready ? ('🎉 ' + (dst.goalNum >= DAN_WORKSHOP_GOAL ? '중앙심사 응시 조건 충족!' : '승단 심사 조건 충족!'))
            : (dst.missing.length ? ('부족: ' + dst.missing.join(' · ')) : '확인 필요'));
        danBlock = '<div class="roster-dan">' +
          '<div class="roster-dan-head"><strong>🥋 승단 조건 <small>' + (dst.goal ? (esc(dst.cur) + ' → ' + esc(dst.goal) + ' · ' + dst.years + '년') : '최고 단수') + '</small></strong>' +
            '<span class="dan-badge ' + (dst.ready ? 'ok' : (dst.maxed ? 'is-none' : 'need')) + '">' + esc(danBadge) + '</span></div>' +
          '<div class="roster-dan-fields">' +
            '<label><span>단증 취득일</span><input type="date" data-dan-date="' + id + '" value="' + esc(s.dan_acquired_at || '') + '" max="' + isoDate(todayDate()) + '"></label>' +
            '<label><span>정규 강습회</span><select data-dan-count="' + id + '" aria-label="' + esc(s.name) + ' 강습회 이수 횟수">' + danCountOpts + '</select></label>' +
          '</div>' +
          '<input type="text" data-dan-notes="' + id + '" value="' + esc(s.workshop_notes || '') + '" placeholder="강습회 수료 메모 (예: 2025 하반기, 2026 상반기)" maxlength="200" aria-label="' + esc(s.name) + ' 강습회 메모">' +
          '<p class="roster-dan-sum">' + esc(dst.periodText || '') + (dst.wsRequired ? (' · 강습회 ' + dst.wc + '/' + DAN_WORKSHOP_NEED + '회' + (dst.wMet ? ' ✅' : '')) : '') + '</p>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-dan-save="' + id + '">승단 조건 저장</button>' +
        '</div>';
      }
      var genderRow = '<div class="roster-gender">' +
        '<span class="rg-label">성별</span>' +
        '<div class="gender-seg" role="group" aria-label="' + esc(s.name) + ' 성별">' +
          '<button type="button" class="gender-opt' + (s.gender === '남' ? ' on' : '') + '" data-gender-set="' + id + '" data-gender-val="남" aria-pressed="' + (s.gender === '남' ? 'true' : 'false') + '">♂ 남</button>' +
          '<button type="button" class="gender-opt is-f' + (s.gender === '여' ? ' on' : '') + '" data-gender-set="' + id + '" data-gender-val="여" aria-pressed="' + (s.gender === '여' ? 'true' : 'false') + '">♀ 여</button>' +
        '</div>' +
        (s.gender ? '' : '<span class="rg-none">미입력 — 눌러서 저장</span>') +
      '</div>';
      return '<article class="roster-card is-linked" data-kid="' + id + '">' +
        '<div class="roster-head">' +
          '<span class="roster-avatar">' + esc(s.initial) + '</span>' +
          '<span class="roster-info"><strong>' + rankBadgeHTML(s.rank, 'is-sm') + '<span>' + esc(s.name) + '</span>' + adminGenderBadge(s.gender) + '</strong><small>' + rowSub + '</small></span>' +
          badge +
        '</div>' +
        '<div class="roster-meta">' +
          '<label class="rank-select"><span>급수·단수</span>' +
            '<select data-rank="' + id + '" aria-label="' + esc(s.name) + ' 급수·단수 변경">' + rankOpts + '</select>' +
          '</label>' +
          '<div class="roster-sticker"><span>칭찬 스티커</span><strong>★ ' + s.mission_points + '</strong><small>Lv.' + s.level + ' ' + esc(levelName(s.level)) + ' · ⚡ ' + fmtNum(combatPowerCalc(s.lifetime_points, (s.unlocked || []).length, s.level, s.rank)) + '</small></div>' +
        '</div>' +
        genderRow +
        '<div class="roster-times">' +
          '<span>등원 <b>' + (a.inTime || '–') + '</b></span>' +
          '<span>하원 <b>' + (a.outTime || '–') + '</b></span>' +
        '</div>' +
        contactBlock +
        '<div class="roster-pin">' +
          '<label><span>간편번호<em>이름 + 4자리 로그인</em></span>' +
          '<input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" data-pin="' + id + '" value="' + esc(s.student_pin || '') + '" placeholder="미설정" aria-label="' + esc(s.name) + ' 간편번호 4자리"></label>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-pin-save="' + id + '">저장</button>' +
        '</div>' +
        '<div class="roster-shuttle">' +
          '<label class="chk chk--shuttle"><input type="checkbox" data-sh-use="' + id + '"' + (s.shuttle_use ? ' checked' : '') + '><span>🚌 차량 이용</span></label>' +
          '<select data-sh-route="' + id + '" aria-label="' + esc(s.name) + ' 차량 권역">' + shuttleRouteOptionsEx(s.shuttle_route) + '</select>' +
          '<input type="text" class="sh-route-custom" data-sh-route-text="' + id + '" value="' + esc((s.shuttle_route && SHUTTLE_ROUTES.indexOf(s.shuttle_route) < 0) ? s.shuttle_route : '') + '" placeholder="권역 직접 입력 (예: 삼각동)" maxlength="40" aria-label="' + esc(s.name) + ' 차량 권역 직접 입력"' + ((s.shuttle_route && SHUTTLE_ROUTES.indexOf(s.shuttle_route) < 0) ? '' : ' hidden') + '>' +
          '<label class="sh-time-wrap"><span>🕐 고정 탑승</span><input type="time" data-sh-time="' + id + '" value="' + esc(s.shuttle_time || '') + '" aria-label="' + esc(s.name) + ' 고정 탑승 시간"></label>' +
          '<div class="sh-days-wrap"><span class="sh-days-label">📅 탑승 요일</span><div class="day-chips" data-sh-days="' + id + '" role="group" aria-label="' + esc(s.name) + ' 고정 탑승 요일">' + dayChipsHTML('data-sh-day="' + id + '"', s.shuttle_days) + '</div></div>' +
          '<div class="sh-pickup-wrap">' +
            '<label class="sh-stop-wrap"><span>📍 픽업 장소</span><input type="text" data-sh-stop="' + id + '" value="' + esc(s.shuttle_stop || '') + '" placeholder="예: 일곡위파크 정문 앞" maxlength="60" aria-label="' + esc(s.name) + ' 픽업 장소"></label>' +
            '<button type="button" class="btn btn-ghost btn-sm sh-geo-btn" data-sh-geo="' + id + '">📍 지도 위치 찾기</button>' +
            '<span class="sh-geo-msg" data-sh-geo-msg="' + id + '"' + (s.shuttle_lat != null && s.shuttle_lng != null ? '' : ' hidden') + '>' + (s.shuttle_lat != null && s.shuttle_lng != null ? '📍 지도 반영됨' : '') + '</span>' +
          '</div>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-sh-save="' + id + '">저장</button>' +
        '</div>' +
        danBlock +
        '<div class="roster-actions">' + actions + '</div>' +
        '<div class="roster-manage">' +
          '<button type="button" class="btn btn-ghost btn-sm" data-st-active="' + id + '" data-active="0">⏸️ 휴원</button>' +
          '<button type="button" class="btn btn-ghost btn-sm is-danger" data-st-delete="' + id + '">🗑️ 완전 삭제</button>' +
        '</div>' +
        '<div class="sticker-give">' +
          '<select data-reason="' + id + '" aria-label="' + esc(s.name) + ' 칭찬 사유 선택">' + reasonOpts + '</select>' +
          '<button type="button" class="btn btn-gold" data-give="' + id + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.2 1 5.9L12 17l-5.2 2.8 1-5.9L3.5 9.7l5.9-.8Z"/></svg>+ 칭찬 스티커 주기</button>' +
        '</div>' +
      '</article>';
    }).join('') : '<div class="log-empty">' + (list.length ? '조건에 맞는 관원이 없습니다. 검색어나 필터를 바꿔 보세요.' : '활성 관원이 없습니다. 휴원 관원을 복귀시키거나 ➕ 관원 등록에서 새 관원을 등록해 주세요.') + '</div>';

    var inactiveHtml = '';
    if (inactiveList.length) {
      inactiveHtml = '<div class="inactive-wrap">' +
        '<button type="button" class="inactive-toggle" id="inactiveToggleBtn" aria-expanded="' + (ui.showInactive ? 'true' : 'false') + '">⏸️ 휴원 관원 (' + inactiveList.length + '명) ' + (ui.showInactive ? '숨기기 ▴' : '보기 ▾') + '</button>' +
        '<div class="inactive-list" id="inactiveList"' + (ui.showInactive ? '' : ' hidden') + '>' +
          inactiveList.map(function (s) {
            var daysTxt = s.shuttle_use ? (' · 🚌 ' + (s.shuttle_route || '권역 미지정')) : '';
            return '<article class="roster-card is-inactive" data-kid="' + s.id + '">' +
              '<div class="roster-head">' +
                '<span class="roster-avatar">' + esc(s.initial) + '</span>' +
                '<span class="roster-info"><strong>' + rankBadgeHTML(s.rank, 'is-sm') + '<span>' + esc(s.name) + '</span>' + adminGenderBadge(s.gender) + '</strong><small>' + esc([s.clsName, s.grade].filter(Boolean).join(' · ')) + daysTxt + ' · ⚡ ' + fmtNum(combatPowerCalc(s.lifetime_points, (s.unlocked || []).length, s.level, s.rank)) + '</small></span>' +
                '<span class="status-badge none">⏸️ 휴원</span>' +
              '</div>' +
              '<div class="roster-manage">' +
                '<button type="button" class="btn btn-ghost btn-sm" data-st-active="' + s.id + '" data-active="1">▶️ 복귀</button>' +
                '<button type="button" class="btn btn-ghost btn-sm is-danger" data-st-delete="' + s.id + '">🗑️ 완전 삭제</button>' +
              '</div>' +
            '</article>';
          }).join('') +
        '</div>' +
      '</div>';
    }
    roster.innerHTML = activeHtml + inactiveHtml;

    $all('[data-st-active]', roster).forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-st-active');
        var toActive = b.getAttribute('data-active') === '1';
        var rs = (ADMIN.roster || []).filter(function (x) { return x.id === id; })[0];
        var nm = rs ? rs.name : '관원';
        var msg = toActive
          ? (nm + ' 관원을 복귀시킬까요?\n다시 출석·차량 명단에 나타납니다.')
          : (nm + ' 관원을 휴원 처리할까요?\n출석·차량 명단에서 숨겨집니다.');
        if (typeof window.confirm === 'function' && !window.confirm(msg)) return;
        b.disabled = true;
        rpcCall('instructor_set_student_active', { p_pin: ADMIN.pin, p_student_id: id, p_active: toActive }).then(function () {
          showToast('⏸️ ' + nm + (toActive ? ' 관원 복귀 완료 · 다시 명단에 표시됩니다' : ' 관원 휴원 처리됨 · 명단에서 숨김'));
          return adminRefreshRoster();
        }).catch(function (e) { b.disabled = false; showToast('처리하지 못했습니다: ' + ((e && e.message) || e)); });
      });
    });
    $all('[data-st-delete]', roster).forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-st-delete');
        var rs = (ADMIN.roster || []).filter(function (x) { return x.id === id; })[0];
        var nm = rs ? rs.name : '관원';
        if (typeof window.confirm === 'function' && !window.confirm(nm + ' 관원을 완전히 삭제할까요?\n출석·스티커 기록이 모두 지워지고 되돌릴 수 없습니다.')) return;
        b.disabled = true;
        rpcCall('instructor_delete_student', { p_pin: ADMIN.pin, p_student_id: id }).then(function () {
          showToast('🗑️ ' + nm + ' 관원을 완전히 삭제했습니다');
          return adminRefreshRoster();
        }).catch(function (e) { b.disabled = false; showToast('삭제하지 못했습니다: ' + ((e && e.message) || e)); });
      });
    });
    var itg = $('#inactiveToggleBtn', roster);
    if (itg) itg.addEventListener('click', function () { ui.showInactive = !ui.showInactive; renderAdminReal(); });

    $all('[data-act]', roster).forEach(function (b) {
      b.addEventListener('click', function () { adminAction(b.getAttribute('data-act'), b.getAttribute('data-kid')); });
    });
    $all('[data-rank]', roster).forEach(function (sel) {
      sel.addEventListener('change', function () { changeRank(sel.getAttribute('data-rank'), sel.value); });
    });
    $all('[data-reason]', roster).forEach(function (sel) {
      sel.addEventListener('change', function () { ui.reason[sel.getAttribute('data-reason')] = sel.value; });
    });
    $all('[data-give]', roster).forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-give');
        giveSticker(id, ui.reason[id] || PRAISE_REASONS[0]);
      });
    });
    $all('[data-pin-save]', roster).forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-pin-save');
        var inp = roster.querySelector('[data-pin="' + id + '"]');
        saveStudentPin(id, ((inp && inp.value) || '').trim());
      });
    });
    // 관원별 저장된 픽업 좌표를 캐시에 올린다 (픽업 장소/권역이 그대로면 재사용)
    (ADMIN.roster || []).forEach(function (s) {
      if (s.shuttle_lat != null && s.shuttle_lng != null) {
        ADMIN_SHUTTLE.geo[s.id] = { lat: s.shuttle_lat, lng: s.shuttle_lng, label: '저장된 위치', query: (s.shuttle_route || '') + '|' + (s.shuttle_stop || '') };
      } else {
        delete ADMIN_SHUTTLE.geo[s.id];
      }
    });
    $all('[data-sh-route]', roster).forEach(function (sel) {
      sel.addEventListener('change', function () {
        var id = sel.getAttribute('data-sh-route');
        var txt = roster.querySelector('[data-sh-route-text="' + id + '"]');
        if (txt) {
          txt.hidden = sel.value !== '__custom__';
          if (!txt.hidden) { try { txt.focus(); } catch (e) { /* noop */ } }
        }
      });
    });
    $all('[data-sh-geo]', roster).forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-sh-geo');
        var route = roster.querySelector('[data-sh-route="' + id + '"]');
        var routeTxtEl = roster.querySelector('[data-sh-route-text="' + id + '"]');
        var stop = roster.querySelector('[data-sh-stop="' + id + '"]');
        var msgEl = roster.querySelector('[data-sh-geo-msg="' + id + '"]');
        var stopTxt = String((stop && stop.value) || '').trim();
        var routeTxt = readRouteWithCustom(route, routeTxtEl);
        if (stopTxt.length < 2) { setGeoMsg(msgEl, '📍 픽업 장소를 먼저 입력해 주세요', true); return; }
        b.disabled = true;
        setGeoMsg(msgEl, '위치 찾는 중…', false);
        geocodeAddress(stopTxt, routeTxt).then(function (hit) {
          b.disabled = false;
          if (hit) {
            ADMIN_SHUTTLE.geo[id] = { lat: hit.lat, lng: hit.lng, label: hit.label, query: routeTxt + '|' + stopTxt };
            setGeoMsg(msgEl, '📍 지도 반영됨 · ' + hit.label + (hit.address ? ' (' + hit.address + ')' : ''), false);
          } else {
            setGeoMsg(msgEl, '⚠️ 위치를 찾지 못했어요 — 주소를 더 구체적으로 적어 주세요', true);
          }
        });
      });
    });
    $all('[data-sh-save]', roster).forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-sh-save');
        var use = roster.querySelector('[data-sh-use="' + id + '"]');
        var route = roster.querySelector('[data-sh-route="' + id + '"]');
        var routeTxtEl = roster.querySelector('[data-sh-route-text="' + id + '"]');
        var stop = roster.querySelector('[data-sh-stop="' + id + '"]');
        var time = roster.querySelector('[data-sh-time="' + id + '"]');
        var msgEl = roster.querySelector('[data-sh-geo-msg="' + id + '"]');
        var days = $all('[data-sh-day="' + id + '"]', roster).filter(function (c) { return c.checked; }).map(function (c) { return c.value; });
        var routeTxt = readRouteWithCustom(route, routeTxtEl);
        var stopTxt = stop ? String(stop.value || '').trim() : '';
        var patch = {
          shuttle_use: !!(use && use.checked),
          shuttle_route: routeTxt,
          shuttle_stop: stopTxt,
          shuttle_time: time ? String(time.value || '').trim() : '',
          shuttle_days: days,
          shuttle_lat: null,
          shuttle_lng: null
        };
        var qKey = routeTxt + '|' + stopTxt;
        var cached = ADMIN_SHUTTLE.geo[id];
        function send(lat, lng) { patch.shuttle_lat = lat; patch.shuttle_lng = lng; saveStudentShuttle(id, patch); }
        if (!stopTxt) { send(null, null); return; }
        if (cached && cached.query === qKey && cached.lat != null) { send(cached.lat, cached.lng); return; }
        b.disabled = true;
        setGeoMsg(msgEl, '위치 찾는 중…', false);
        geocodeAddress(stopTxt, routeTxt).then(function (hit) {
          b.disabled = false;
          if (hit) {
            ADMIN_SHUTTLE.geo[id] = { lat: hit.lat, lng: hit.lng, label: hit.label, query: qKey };
            setGeoMsg(msgEl, '📍 지도 반영됨 · ' + hit.label, false);
            send(hit.lat, hit.lng);
          } else {
            setGeoMsg(msgEl, '⚠️ 위치를 찾지 못해 주소만 저장합니다', true);
            send(null, null);
          }
        });
      });
    });
    $all('[data-rc-save]', roster).forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-rc-save');
        var pEl = roster.querySelector('[data-rc-parent="' + id + '"]');
        var sEl = roster.querySelector('[data-rc-student="' + id + '"]');
        saveStudentContact(id, {
          parent_phone: pEl ? String(pEl.value || '').trim() : '',
          student_phone: sEl ? String(sEl.value || '').trim() : ''
        });
      });
    });
    $all('[data-dan-save]', roster).forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-dan-save');
        var dEl = roster.querySelector('[data-dan-date="' + id + '"]');
        var cEl = roster.querySelector('[data-dan-count="' + id + '"]');
        var nEl = roster.querySelector('[data-dan-notes="' + id + '"]');
        saveStudentDan(id, {
          dan_acquired_at: dEl ? (dEl.value || null) : null,
          workshop_count: cEl ? Number(cEl.value) : 0,
          workshop_notes: nEl ? String(nEl.value || '').trim() : ''
        });
      });
    });
    $all('[data-gender-set]', roster).forEach(function (b) {
      b.addEventListener('click', function () {
        saveStudentGender(b.getAttribute('data-gender-set'), b.getAttribute('data-gender-val'));
      });
    });
  }

  /* ----- 관장님 모드: 관원 연락처(학부모/보호자 · 아이/관원) 저장 ----- */
  function saveStudentContact(kidId, patch) {
    var rs = (ADMIN.roster || []).filter(function (x) { return x.id === kidId; })[0];
    if (!rs) return;
    if (patch.parent_phone && phoneDigits(patch.parent_phone).length < 9) { showToast('학부모/보호자 연락처를 다시 확인해 주세요'); return; }
    if (patch.student_phone && phoneDigits(patch.student_phone).length < 9) { showToast('관원(아이/본인) 연락처를 다시 확인해 주세요'); return; }
    rpcCall('instructor_update_student', { p_pin: ADMIN.pin, p_student_id: kidId, p_patch: patch })
      .then(function () {
        var parts = [];
        if (phoneDigits(patch.parent_phone)) parts.push('보호자 ' + phoneFmt(patch.parent_phone));
        if (phoneDigits(patch.student_phone)) parts.push('관원 ' + phoneFmt(patch.student_phone));
        showToast(rs.name + ' 연락처 저장됨' + (parts.length ? ' · ' + parts.join(' · ') : ' (비움)'));
        return adminRefreshRoster();
      })
      .catch(function (e) { showToast(e.message); adminRefreshRoster(); });
  }

  /* ----- 관장님 모드: 성인부 유단자 단증일 · 강습회 횟수 저장 ----- */
  function saveStudentDan(kidId, patch) {
    var rs = (ADMIN.roster || []).filter(function (x) { return x.id === kidId; })[0];
    if (!rs) return;
    rpcCall('instructor_update_student', { p_pin: ADMIN.pin, p_student_id: kidId, p_patch: patch })
      .then(function () {
        showToast(rs.name + ' 승단 조건 저장됨' + (patch.dan_acquired_at ? ' · ' + patch.dan_acquired_at + ' 취득' : ''));
        return adminRefreshRoster();
      })
      .then(reloadMyData)
      .catch(function (e) { showToast(e.message); adminRefreshRoster(); });
  }

  /* ----- 관장님 모드: 관원 차량 이용 설정 · 오늘 차량 탑승 명단 · 실시간 운행 ----- */
  function saveStudentShuttle(kidId, patch) {
    var rs = (ADMIN.roster || []).filter(function (x) { return x.id === kidId; })[0];
    if (!rs) return;
    rpcCall('instructor_update_student', { p_pin: ADMIN.pin, p_student_id: kidId, p_patch: patch })
      .then(function () {
        var label = patch.shuttle_use
          ? ('차량 이용 · ' + (patch.shuttle_route || '권역 미지정') + (patch.shuttle_stop ? ' · ' + patch.shuttle_stop : '') + (patch.shuttle_time ? ' · 고정 ' + patch.shuttle_time : '') + (Array.isArray(patch.shuttle_days) ? ' · ' + shuttleDaysText(patch.shuttle_days) : ''))
          : '차량 이용 안 함';
        showToast(rs.name + ' ' + label + ' 저장됨');
        ADMIN_SHUTTLE.courseDirty = false; // 고정 탑승 시간이 바뀌면 오늘 코스 기본값도 다시 채운다
        return adminRefreshRoster();
      })
      .catch(function (e) { showToast(e.message); adminRefreshRoster(); });
  }

  function fmtHMS(ts) {
    if (!ts) return '–';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '–';
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function loadInstructorShuttle() {
    if (!sb || !ADMIN.unlocked || !ADMIN.pin) return Promise.resolve();
    var rosterCall = ADMIN.role === 'shuttle'
      ? rpcCall('shuttle_roster', { p_pin: ADMIN.pin, p_ride_date: kstTodayIso() })
      : rpcCall('instructor_shuttle_roster', { p_pin: ADMIN.pin, p_ride_date: kstTodayIso() });
    return Promise.all([
      rosterCall,
      rpcCall('get_shuttle_live', { p_pin_name: null, p_pin: ADMIN.pin }),
      rpcCall('instructor_shuttle_requests', { p_pin: ADMIN.pin })
    ]).then(function (res) {
      ADMIN_SHUTTLE.rows = Array.isArray(res[0]) ? res[0] : [];
      ADMIN_SHUTTLE.live = res[1] || null;
      ADMIN_SHUTTLE.reqs = Array.isArray(res[2]) ? res[2] : [];
      renderAdminShuttle();
      updateCoursePushHint();
      if (ui.tab === 'admin' && ui.adminSec === 'dash') renderDirectorDashboard();
    }).catch(function () { /* noop */ });
  }
  function rowShuttleDays(r) { return normalizeShuttleDays(r && r.shuttle_days); }
  function rowRidesToday(r) {
    var b = (r && r.boarding) || '';
    if (b === 'pickup' || b === 'skip') return false;
    if (b === 'ride') return true; // 학부모가 오늘 직접 탑승으로 지정·승인 → 요일과 무관하게 포함
    return rowShuttleDays(r).indexOf(kstWeekday()) >= 0;
  }
  function rowIsDayOff(r) {
    var b = (r && r.boarding) || '';
    return !b && rowShuttleDays(r).indexOf(kstWeekday()) < 0;
  }
  // "16:00 – 17:00" 같은 시각 문자열에서 첫 HH:MM 추출
  function hhmmFromText(t) {
    var m = String(t || '').match(/(\d{1,2})\s*[:：]\s*(\d{2})/);
    if (!m) return null;
    var h = Number(m[1]), mi = Number(m[2]);
    if (h < 0 || h > 23 || mi < 0 || mi > 59) return null;
    return pad(h) + ':' + pad(mi);
  }
  // 관원이 어느 부(1~4부) 수업인지: ① class_time 시작 시각 ② 비어 있으면 고정 탑승 시간 직전의 부
  function rowClassSlot(r) {
    var t = hhmmFromText(r && r.class_time);
    if (t) {
      var tm = hhmmToMin(t);
      for (var i = 0; i < SHUTTLE_ARRIVE_SLOTS.length; i++) if (SHUTTLE_ARRIVE_SLOTS[i].start === t) return SHUTTLE_ARRIVE_SLOTS[i].value;
      for (var j = 0; j < SHUTTLE_ARRIVE_SLOTS.length; j++) {
        var s = SHUTTLE_ARRIVE_SLOTS[j];
        if (tm >= hhmmToMin(s.start) && tm < hhmmToMin(s.end)) return s.value;
      }
      var best = null, bd = Infinity;
      SHUTTLE_ARRIVE_SLOTS.forEach(function (s) { var d = Math.abs(hhmmToMin(s.start) - tm); if (d < bd) { bd = d; best = s; } });
      return (best && bd <= 90) ? best.value : null;
    }
    var st = hhmmFromText(r && r.shuttle_time);
    if (st) {
      var sm = hhmmToMin(st), pick = null;
      SHUTTLE_ARRIVE_SLOTS.forEach(function (s) {
        var diff = hhmmToMin(s.start) - sm;
        if (diff >= 0 && diff <= 90 && (pick == null || diff < pick.diff)) pick = { value: s.value, diff: diff };
      });
      return pick ? pick.value : null;
    }
    return null;
  }
  function inCoursePart(r) {
    if (ADMIN_SHUTTLE.part === 'all') return true;
    return rowClassSlot(r) === ADMIN_SHUTTLE.part;
  }
  function rowCourseOrder(r, dir) {
    var v = dir === 'out' ? r.out_stop_order : r.stop_order;
    return v == null ? null : Number(v);
  }
  function rowCourseEta(r, dir) {
    return String((dir === 'out' ? r.out_eta_time : r.eta_time) || '').trim();
  }
  function renderAdminShuttle() {
    var box = $('#adminShuttleRoster');
    var dateEl = $('#adminShuttleDate');
    var driveBar = $('#shuttleDriveBar');
    if (!box || !driveBar) return;
    var now = todayDate();
    if (dateEl) dateEl.textContent = (now.getMonth() + 1) + '월 ' + now.getDate() + '일 (' + WEEK[now.getDay()] + ') 기준';

    var live = ADMIN_SHUTTLE.live;
    var running = !!(live && live.is_running) || ADMIN_SHUTTLE.tracking;
    driveBar.className = 'shuttle-drive' + (running ? ' is-on' : '');
    var info;
    if (running) {
      var when = ADMIN_SHUTTLE.lastSentAt ? fmtHMS(ADMIN_SHUTTLE.lastSentAt) : fmtHMS(live && live.updated_at);
      var coords = (live && live.lat != null && live.lng != null)
        ? (' · ' + Number(live.lat).toFixed(4) + ', ' + Number(live.lng).toFixed(4)) : '';
      info = '<strong>운행 중</strong><small>최근 전송 ' + when + coords + (ADMIN_SHUTTLE.tracking ? ' · 이 기기에서 위치 전송 중' : '') + '</small>';
    } else {
      info = '<strong>운행 대기 중</strong><small>운행을 시작하면 이 기기의 위치가 학부모 지도로 전송됩니다.</small>';
    }
    driveBar.innerHTML = '<div class="shuttle-drive-info">' + info + '</div>' +
      '<button type="button" class="btn-drive' + (running ? ' stop' : '') + '" id="shuttleDriveBtn">' + (running ? '운행 종료' : '🚌 차량 운행 시작') + '</button>';
    var dbtn = $('#shuttleDriveBtn');
    if (dbtn) dbtn.addEventListener('click', function () { if (running) stopShuttleTracking(); else startShuttleTracking(); });

    renderAdminShuttleReqs();
    renderAdminCourse(false);

    var rows = ADMIN_SHUTTLE.rows || [];
    if (!rows.length) {
      box.innerHTML = '<div class="log-empty">차량 이용 관원이 없습니다. 위 관원 명부에서 <b>🚌 차량 이용</b>을 체크하고 저장해 주세요.</div>';
      return;
    }
    var todayKo = kstWeekday();
    var activeRows = rows.filter(function (r) { return !rowIsDayOff(r); });
    var dayOffRows = rows.filter(rowIsDayOff);
    var groups = {}; var order = [];
    SHUTTLE_ROUTES.concat(['미지정']).forEach(function (r) { groups[r] = []; order.push(r); });
    activeRows.forEach(function (r) {
      var key = (r.route && String(r.route).trim()) ? String(r.route).trim() : '미지정';
      if (!groups[key]) { groups[key] = []; order.push(key); }
      groups[key].push(r);
    });
    var groupsHtml = order.filter(function (k) { return groups[k] && groups[k].length; }).map(function (route) {
      var list = groups[route].slice().sort(function (a, b) {
        var ao = a.stop_order == null ? 9999 : Number(a.stop_order);
        var bo = b.stop_order == null ? 9999 : Number(b.stop_order);
        if (ao !== bo) return ao - bo;
        return String(a.name).localeCompare(String(b.name));
      });
      var ride = list.filter(rowRidesToday).length;
      var pickup = list.filter(function (r) { return r.boarding === 'pickup'; }).length;
      var skip = list.filter(function (r) { return r.boarding === 'skip'; }).length;
      return '<div class="sh-group">' +
        '<div class="sh-group-head"><strong>📍 ' + esc(route) + ' · ' + list.length + '명</strong>' +
          '<div class="sh-group-counts">' +
            '<span class="sh-count ride">탑승 예정 ' + ride + '</span>' +
            '<span class="sh-count pickup">직접 등하원 ' + pickup + '</span>' +
            (skip ? '<span class="sh-count">오늘 안 탐 ' + skip + '</span>' : '') +
          '</div></div>' +
        '<div class="sh-rows">' + list.map(function (r) {
          var b = r.boarding || 'ride';
          var lbl = b === 'ride' ? '🚌 탑승 예정' : (b === 'pickup' ? '🚶 직접 등하원' : '오늘 안 탐');
          var phone = phoneDigits(r.phone);
          var sPhone = phoneDigits(r.student_phone);
          var telHtml = '';
          if (phone) telHtml += '<a href="tel:' + esc(phone) + '">📞 학부모 ' + esc(phoneFmt(r.phone)) + '</a>';
          if (sPhone) telHtml += '<a class="is-student" href="tel:' + esc(sPhone) + '">📞 관원 ' + esc(phoneFmt(r.student_phone)) + '</a>';
          if (!telHtml) telHtml = '<small>연락처 없음</small>';
          var hasTemp = !!(r.temp_route || r.temp_stop || r.temp_class_time);
          var orderTag = (r.stop_order != null) ? '<span class="sh-order">' + esc(String(r.stop_order)) + '번' + (r.eta_time ? ' · ' + esc(r.eta_time) : '') + '</span>' : '';
          var fixedTag = r.shuttle_time ? '<span class="sh-fixed">🕐 고정 ' + esc(r.shuttle_time) + '</span>' : '';
          var daysTag = '<span class="sh-days-chip">📅 ' + esc(shuttleDaysText(r.shuttle_days)) + '</span>';
          var geoTip = (r.shuttle_lat != null && r.shuttle_lng != null) ? '<span class="sh-geo-chip">📍 픽업 핀</span>' : '';
          var sub = [r.class_name, r.grade].filter(Boolean).join(' · ');
          if (r.temp_class_time) sub += ' · 오늘 ' + r.temp_class_time;
          return '<div class="sh-row">' +
            '<strong>' + esc(r.name) + '</strong>' +
            '<small>' + esc(sub) + '</small>' +
            telHtml +
            orderTag +
            fixedTag +
            daysTag +
            geoTip +
            (hasTemp ? '<span class="sh-temp">오늘만</span>' : '') +
            '<span class="sh-chip ' + b + '">' + lbl + '</span>' +
            (r.stop ? '<span class="sh-stop">🚏 ' + esc(r.stop) + '</span>' : '') +
          '</div>';
        }).join('') + '</div>' +
      '</div>';
    }).join('');
    var offHtml = '';
    if (dayOffRows.length) {
      offHtml = '<div class="sh-group sh-off-days">' +
        '<div class="sh-group-head"><strong>🚫 오늘 미탑승 요일 · 오늘(' + esc(todayKo) + ')은 고정 요일 아님 ' + dayOffRows.length + '명</strong>' +
          '<div class="sh-group-counts"><span class="sh-count">오늘 코스 기본 제외</span></div></div>' +
        '<div class="sh-rows">' + dayOffRows.map(function (r) {
          return '<div class="sh-row is-off">' +
            '<strong>' + esc(r.name) + '</strong>' +
            '<small>' + esc([r.class_name, r.grade].filter(Boolean).join(' · ')) + '</small>' +
            '<span class="sh-days-chip">📅 ' + esc(shuttleDaysText(r.shuttle_days)) + '</span>' +
            (r.shuttle_time ? '<span class="sh-fixed">🕐 고정 ' + esc(r.shuttle_time) + '</span>' : '') +
            ((r.shuttle_lat != null && r.shuttle_lng != null) ? '<span class="sh-geo-chip">📍 픽업 핀</span>' : '') +
            '<span class="sh-chip skip">오늘 미탑승 요일</span>' +
            (r.stop ? '<span class="sh-stop">🚏 ' + esc(r.stop) + '</span>' : '') +
          '</div>';
        }).join('') + '</div>' +
      '</div>';
    }
    box.innerHTML = groupsHtml + offHtml;
  }

  /* ----- 관장님 모드: 탑승 위치 · 시간 변경 신청 목록 (승인 자동 반영 · 반려) ----- */
  function renderAdminShuttleReqs() {
    var box = $('#adminShuttleReqs');
    if (!box) return;
    var all = ADMIN_SHUTTLE.reqs || [];
    var pending = all.filter(function (r) { return r.status === 'pending'; });
    var done = all.filter(function (r) { return r.status !== 'pending'; }).slice(0, 3);
    var html = '<div class="sreq-head"><strong>✏️ 탑승 위치 · 시간 변경 신청 (대기 ' + pending.length + '건)</strong></div>';
    if (!pending.length) {
      html += '<p class="sreq-empty">대기 중인 변경 신청이 없어요.</p>';
    } else {
      html += pending.map(function (r) {
        var changes = '';
        if (r.req_type === 'stop' || r.req_type === 'both') {
          var cur = [r.cur_route, r.cur_stop].filter(Boolean).join(' · ') || '미지정';
          var nxt = [r.new_route, r.new_stop].filter(Boolean).join(' · ') || '변경';
          changes += '<span class="sreq-chg">🚏 탑승 위치 <s>' + esc(cur) + '</s> → <b>' + esc(nxt) + '</b></span>';
        }
        if (r.req_type === 'time' || r.req_type === 'both') {
          changes += '<span class="sreq-chg">🕐 수업 시간 <s>' + esc(r.cur_class_time || '–') + '</s> → <b>' + esc(r.new_class_time || '') + '</b></span>';
        }
        var when = '';
        if (r.created_at) { var d = new Date(r.created_at); if (!isNaN(d.getTime())) when = (d.getMonth() + 1) + '.' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
        return '<div class="sreq-row" data-req-row="' + esc(r.id) + '">' +
          '<div class="sreq-main">' +
            '<strong>' + esc(r.student_name) + ' <small>' + esc([r.class_name, r.grade].filter(Boolean).join(' · ')) + '</small></strong>' +
            '<div class="sreq-changes">' + changes + '</div>' +
            '<small class="sreq-meta">' + (r.is_permanent ? '고정 변경' : '오늘만 임시 변경') + (when ? ' · ' + when : '') + (r.reason ? ' · 메모: ' + esc(r.reason) : '') + '</small>' +
          '</div>' +
          '<div class="sreq-actions">' +
            '<button type="button" class="btn btn-green btn-sm" data-req-approve="' + esc(r.id) + '">승인(자동 반영)</button>' +
            '<button type="button" class="btn btn-ghost btn-sm" data-req-reject="' + esc(r.id) + '">반려</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }
    if (done.length) {
      html += '<div class="sreq-done">' + done.map(function (r) {
        var when = '';
        if (r.resolved_at) { var d = new Date(r.resolved_at); if (!isNaN(d.getTime())) when = (d.getMonth() + 1) + '.' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
        return '<div class="sreq-done-row"><span>' + esc(r.student_name) + ' · ' + esc(shuttleReqSummary(r)) + (when ? ' · ' + when : '') + '</span>' +
          '<span class="sh-req-status ' + esc(r.status) + '">' + esc(SHUTTLE_REQ_STATUS[r.status] || r.status) + '</span></div>';
      }).join('') + '</div>';
    }
    box.innerHTML = html;
    box.hidden = false;
    $all('[data-req-approve]', box).forEach(function (b) {
      b.addEventListener('click', function () { resolveShuttleRequest(b.getAttribute('data-req-approve'), true, b); });
    });
    $all('[data-req-reject]', box).forEach(function (b) {
      b.addEventListener('click', function () { resolveShuttleRequest(b.getAttribute('data-req-reject'), false, b); });
    });
  }
  function resolveShuttleRequest(reqId, approve, btn) {
    if (!sb || !ADMIN.pin) return;
    var req = (ADMIN_SHUTTLE.reqs || []).filter(function (r) { return r.id === reqId; })[0] || null;
    var row = btn ? btn.closest('.sreq-row') : null;
    if (row) $all('button', row).forEach(function (b) { b.disabled = true; });
    rpcCall('instructor_resolve_shuttle_request', { p_pin: ADMIN.pin, p_request_id: reqId, p_approve: !!approve })
      .then(function (res) {
        var nm = (req && req.student_name) || (res && res.student && res.student.name) || '관원';
        if (approve) {
          var perm = !!(res && res.is_permanent);
          showToast('✅ ' + nm + ' 승인 · ' + (perm ? '기본 정보에 반영됨' : '오늘 차량 명단에 반영됨(오늘만)'));
          ADMIN_SHUTTLE.courseDirty = false; // 관원 명부·차량 명단·코스 즉시 갱신
          if (ADMIN.role === 'shuttle') return loadInstructorShuttle();
          return adminRefreshRoster();
        }
        showToast(nm + ' 변경 신청을 반려했습니다');
        return loadInstructorShuttle();
      })
      .catch(function (e) {
        if (row) $all('button', row).forEach(function (b) { b.disabled = false; });
        showToast('처리하지 못했습니다: ' + ((e && e.message) || e));
        loadInstructorShuttle();
      });
  }

  /* ----- 관장님 모드: 오늘 차량 코스 짜기 (순번 ▲▼ · 예정 시각 · 최단거리 자동 코스) ----- */
  /* 합승 정류장(같은 픽업 장소) 묶기 — ① 좌표 직선 50m 이내 ② 공백 제거한 장소명 동일 */
  function shuttleStopNorm(s) { return String(s == null ? '' : s).replace(/\s+/g, '').trim(); }
  function sameShuttleStop(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    var sa = shuttleStopNorm(a.stop), sb = shuttleStopNorm(b.stop);
    if (sa && sb && sa === sb) return true;
    var aOk = a.lat != null && a.lng != null && a.lat !== '' && a.lng !== '' && isFinite(Number(a.lat)) && isFinite(Number(a.lng));
    var bOk = b.lat != null && b.lng != null && b.lat !== '' && b.lng !== '' && isFinite(Number(b.lat)) && isFinite(Number(b.lng));
    if (aOk && bOk) return haversineKm(Number(a.lat), Number(a.lng), Number(b.lat), Number(b.lng)) * 1000 <= SHUTTLE_SAME_STOP_M;
    return false;
  }
  // 코스 목록 → 정류장 블록 [{ idx:[목록 인덱스...], label, names, nums, lat, lng, approx, eta }] (목록에 나온 순서)
  function courseStopBlocks(list) {
    list = list || [];
    var n = list.length, parent = [];
    for (var i = 0; i < n; i++) parent[i] = i;
    function find(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; }
    for (var i = 0; i < n; i++) {
      for (var j = i + 1; j < n; j++) {
        if (!sameShuttleStop(list[i], list[j])) continue;
        var ri = find(i), rj = find(j);
        if (ri !== rj) parent[rj] = ri;
      }
    }
    var blocks = [], byRoot = {};
    for (var k = 0; k < n; k++) {
      var r = find(k);
      if (!byRoot[r]) { byRoot[r] = { root: r, idx: [] }; blocks.push(byRoot[r]); }
      byRoot[r].idx.push(k);
    }
    blocks.forEach(function (b) {
      var stopTxt = '', eta = '', lat = null, lng = null, approx = false;
      b.idx.forEach(function (i) {
        var c = list[i] || {};
        if (!stopTxt && c.stop) stopTxt = String(c.stop).trim();
        if (!eta && c.eta_time) eta = String(c.eta_time).trim();
        var ok = c.lat != null && c.lng != null && c.lat !== '' && c.lng !== '' && isFinite(Number(c.lat)) && isFinite(Number(c.lng));
        if (ok && (lat == null || (c.exact && approx))) { lat = Number(c.lat); lng = Number(c.lng); approx = !c.exact; }
      });
      if (lat == null) {
        var rc = routeCoord((list[b.idx[0]] || {}).route) || [DOJO_LAT, DOJO_LNG];
        lat = rc[0]; lng = rc[1]; approx = true;
      }
      b.label = stopTxt;
      b.eta = eta;
      b.lat = lat; b.lng = lng; b.approx = approx;
      b.names = b.idx.map(function (i) { return list[i].name; });
      b.nums = b.idx.map(function (i) { return i + 1; });
    });
    return blocks;
  }
  function buildCourseFromRows() {
    var dir = ADMIN_SHUTTLE.direction || 'in';
    var rows = ADMIN_SHUTTLE.rows || [];
    var ride = rows.filter(function (r) { return rowRidesToday(r) && inCoursePart(r); });
    ride.sort(function (a, b) {
      var ao = rowCourseOrder(a, dir); ao = ao == null ? 9999 : ao;
      var bo = rowCourseOrder(b, dir); bo = bo == null ? 9999 : bo;
      if (ao !== bo) return ao - bo;
      // 오늘 코스에 저장되지 않은 관원은 고정 탑승 시간 오름차순(미입력은 뒤로)
      var at = String(a.shuttle_time || '').trim(), bt = String(b.shuttle_time || '').trim();
      if (at && bt) { if (at !== bt) return at < bt ? -1 : 1; }
      else if (at) return -1;
      else if (bt) return 1;
      return String(a.name).localeCompare(String(b.name));
    });
    ADMIN_SHUTTLE.course = ride.map(function (r) {
      // 좌표 우선순위: 오늘만 임시 정류장 → 픽업 장소 실제 좌표(shuttle_lat/lng) → 저장된 코스 좌표(stop_lat/lng)
      var lat = null, lng = null, src = '';
      function okNum(a, b) { return a != null && a !== '' && b != null && b !== '' && isFinite(Number(a)) && isFinite(Number(b)); }
      if (r.temp_stop) {
        if (okNum(r.stop_lat, r.stop_lng)) { lat = Number(r.stop_lat); lng = Number(r.stop_lng); src = 'temp'; }
      } else if (okNum(r.shuttle_lat, r.shuttle_lng)) {
        lat = Number(r.shuttle_lat); lng = Number(r.shuttle_lng); src = 'pickup';
      } else if (okNum(r.stop_lat, r.stop_lng)) {
        lat = Number(r.stop_lat); lng = Number(r.stop_lng); src = 'stop';
      }
      var ok = lat != null && lng != null && !isNaN(lat) && !isNaN(lng);
      var savedEta = rowCourseEta(r, dir);
      return {
        student_id: r.student_id, name: r.name, route: r.route || '', stop: r.stop || '',
        eta_time: savedEta || (dir === 'out' ? '' : (r.shuttle_time || '')), stop_order: rowCourseOrder(r, dir),
        shuttle_time: r.shuttle_time || '', shuttle_days: rowShuttleDays(r),
        lat: ok ? lat : null, lng: ok ? lng : null, exact: ok, geo_source: src
      };
    });
  }
  function courseSig() {
    return JSON.stringify([ADMIN_SHUTTLE.direction, ADMIN_SHUTTLE.part, ADMIN_SHUTTLE.startTime, ADMIN_SHUTTLE.arriveTime, ADMIN_SHUTTLE.arriveClass, ADMIN_SHUTTLE.departTime, ADMIN_SHUTTLE.departClass, (ADMIN_SHUTTLE.course || []).map(function (c) {
      return [c.student_id, c.name, c.route, c.stop, c.eta_time || '', c.exact ? 1 : 0, c.lat == null ? '' : c.lat, c.lng == null ? '' : c.lng];
    })]);
  }
  function arriveSlotOf(value) {
    for (var i = 0; i < SHUTTLE_ARRIVE_SLOTS.length; i++) if (SHUTTLE_ARRIVE_SLOTS[i].value === value) return SHUTTLE_ARRIVE_SLOTS[i];
    return null;
  }
  function arriveSlotByTime(hhmm) {
    for (var i = 0; i < SHUTTLE_ARRIVE_SLOTS.length; i++) if (SHUTTLE_ARRIVE_SLOTS[i].arrive === hhmm) return SHUTTLE_ARRIVE_SLOTS[i];
    return null;
  }
  function arriveTargetMin() {
    var m = hhmmToMin(ADMIN_SHUTTLE.arriveTime || '15:50');
    return m == null ? hhmmToMin('15:50') : m;
  }
  function departTargetMin() {
    var m = hhmmToMin(ADMIN_SHUTTLE.departTime || '17:00');
    return m == null ? hhmmToMin('17:00') : m;
  }
  // 저장 전 DB(shuttle_daily) 예정 시각과 비교 — 실제로 바뀌거나 새로 잡힌 관원만 (현재 방향 기준)
  function courseChangedList() {
    var dir = ADMIN_SHUTTLE.direction || 'in';
    var oldMap = {};
    (ADMIN_SHUTTLE.rows || []).forEach(function (r) { oldMap[r.student_id] = rowCourseEta(r, dir); });
    var out = [];
    (ADMIN_SHUTTLE.course || []).forEach(function (c, i) {
      var next = String(c.eta_time || '').trim();
      if (!next) return; // 시각이 비면 발송 대상 아님
      var prev = oldMap[c.student_id] || '';
      if (prev !== next) out.push({ student_id: c.student_id, name: c.name, order: i + 1, old_eta: prev, new_eta: next });
    });
    return out;
  }
  function shuttleEtaPushBody(ch, dir) {
    var what = dir === 'out' ? '오늘 도장 하원 차량 예정 시간' : '오늘 도장 차량 예정 시간';
    if (ch.old_eta) return '[' + ch.name + '] ' + what + '이 ' + ch.old_eta + ' → ' + ch.new_eta + '로 변경되었어요.';
    return '[' + ch.name + '] ' + what + '이 ' + ch.new_eta + '로 변경되었어요.';
  }
  function sendShuttleEtaPushes(changed) {
    if (!sb || !sb.functions || !sb.functions.invoke || !changed || !changed.length) return Promise.resolve(null);
    var dir = ADMIN_SHUTTLE.direction || 'in';
    var items = changed.map(function (c) { return { student_id: c.student_id, body: shuttleEtaPushBody(c, dir) }; });
    return sb.functions.invoke('send-push', { body: { pin: ADMIN.pin, mode: 'shuttle_eta', title: SHUTTLE_ETA_TITLE, items: items } })
      .then(function (res) {
        if (res && res.error) {
          if (res.error.context && typeof res.error.context.json === 'function') {
            return res.error.context.json().catch(function () { return null; }).then(function (b) { return { error: (b && b.error) || res.error.message || '발송 실패' }; });
          }
          return { error: res.error.message || '발송 실패' };
        }
        return res ? res.data : null;
      })
      .catch(function (e) { return { error: (e && e.message) || String(e) }; });
  }
  function courseSummaryText(meta) {
    if (!meta) return '';
    var list = ADMIN_SHUTTLE.course || [];
    var parts = ['🏫 도장 출발 ' + meta.depart];
    courseStopBlocks(list).forEach(function (b) {
      if (!b.eta) return;
      if (b.idx.length > 1) parts.push(b.nums.join('·') + '번(' + b.names.join('·') + ') ' + b.eta);
      else parts.push(b.nums[0] + '번 ' + b.eta);
    });
    if (meta.direction === 'out') parts.push('🏁 도장 복귀 ' + meta.returnTime);
    else parts.push('🏁 도장 도착 ' + meta.arrive + ' (수업 10분 전)');
    return parts.join(' → ');
  }
  function updateCourseSummaryUI() {
    var meta = ADMIN_SHUTTLE.courseMeta;
    var dir = ADMIN_SHUTTLE.direction || 'in';
    var sumEl = $('#shCourseSummary');
    if (sumEl) {
      if (meta) {
        sumEl.hidden = false;
        sumEl.innerHTML = '<span class="sh-course-sum-line">' + esc(courseSummaryText(meta)) + '</span>' +
          '<span class="sh-course-sum-meta">🛣️ 왕복 약 ' + meta.totalKm.toFixed(1) + 'km · 약 ' + meta.totalMin + '분 (이동 ' + meta.driveMin + '분 + 정차 ' + meta.dwellMin + '분)' +
          (meta.stops != null ? ' · 정류장 ' + meta.stops + '곳' : '') + ' · ' +
          (meta.source === 'osrm' ? 'OSRM 실제 도로' : '거리 추정 ' + SHUTTLE_FALLBACK_KMH + 'km/h') + '</span>';
      } else {
        sumEl.hidden = true; sumEl.innerHTML = '';
      }
    }
    var info = $('#shCourseInfo');
    if (info) {
      if (meta) info.textContent = (dir === 'out'
        ? ('정방향 계산 완료 · ' + meta.depart + ' 출발 → ' + meta.returnTime + ' 복귀 · 확인 후 저장')
        : ('역산 완료 · ' + meta.depart + ' 출발 → ' + meta.arrive + ' 도착 · 확인 후 저장'));
      else info.textContent = '순서 ▲▼ 조정 · ' + (dir === 'out' ? '하차 ' : '') + '예정 시간 입력 후 저장';
    }
    updateCoursePushHint();
  }
  function updateCoursePushHint() {
    var hintEl = $('#shCoursePushHint');
    if (!hintEl) return;
    var chg = courseChangedList();
    if (!chg.length) {
      hintEl.textContent = '기존 예정 시각과 같은 관원뿐이라 저장해도 푸시는 가지 않아요';
      hintEl.className = 'sh-course-pushhint is-none';
      return;
    }
    hintEl.textContent = '시간 바뀐 관원 ' + chg.length + '명(' + chg.map(function (c) { return c.name + ' ' + (c.old_eta ? c.old_eta + '→' : '신규 ') + c.new_eta; }).join(', ') + ')' +
      (ADMIN_SHUTTLE.notifyPush ? ' · 저장 시 학부모 푸시 발송' : ' · 체크 해제되어 푸시 안 함');
    hintEl.className = 'sh-course-pushhint' + (ADMIN_SHUTTLE.notifyPush ? ' is-on' : ' is-off');
  }
  function destroyAdminCourseMap() {
    if (ADMIN_SHUTTLE.courseMap) {
      try { ADMIN_SHUTTLE.courseMap.remove(); } catch (e) { /* noop */ }
    }
    ADMIN_SHUTTLE.courseMap = null;
    ADMIN_SHUTTLE.courseLine = null;
    ADMIN_SHUTTLE.courseRouteSeq++;
  }
  function straightKm(pts) {
    var t = 0;
    for (var i = 1; i < pts.length; i++) t += haversineKm(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    return t;
  }
  function osrmRouteUrl(points, withGeometry) {
    var path = points.map(function (p) { return p[1].toFixed(6) + ',' + p[0].toFixed(6); }).join(';');
    return 'https://router.project-osrm.org/route/v1/driving/' + path + '?overview=' + (withGeometry ? 'full' : 'false') + '&geometries=geojson&steps=false';
  }
  // points: [[lat,lng], ...] → { legs:[{distance,duration}], distance, duration, coords? }  (8초 타임아웃)
  function fetchOsrmRoute(points, withGeometry) {
    var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { try { ctl.abort(); } catch (e) { /* noop */ } }, 8000) : null;
    return fetch(osrmRouteUrl(points, withGeometry), ctl ? { signal: ctl.signal } : {}).then(function (r) {
      if (timer) clearTimeout(timer);
      if (!r.ok) throw new Error('osrm ' + r.status);
      return r.json();
    }).then(function (j) {
      var route = j && j.routes && j.routes[0];
      if (!route || !Array.isArray(route.legs) || !route.legs.length) throw new Error('no route');
      if (withGeometry && (!route.geometry || !Array.isArray(route.geometry.coordinates))) throw new Error('no geometry');
      return {
        legs: route.legs.map(function (l) { return { distance: Number(l.distance) || 0, duration: Number(l.duration) || 0 }; }),
        distance: Number(route.distance) || 0,
        duration: Number(route.duration) || 0,
        coords: withGeometry ? route.geometry.coordinates.map(function (c) { return [c[1], c[0]]; }) : null
      };
    }).catch(function (e) { if (timer) clearTimeout(timer); throw e; });
  }
  function drawOsrmRoute(map, data, note) {
    if (!map || !window.L) return;
    if (ADMIN_SHUTTLE.courseLine) { try { map.removeLayer(ADMIN_SHUTTLE.courseLine); } catch (e) { /* noop */ } }
    ADMIN_SHUTTLE.courseLine = window.L.polyline(data.coords, { color: '#1E3A8A', weight: 5, opacity: .85 }).addTo(map);
    if (!note) return;
    var meta = ADMIN_SHUTTLE.courseMeta;
    if (meta) {
      note.textContent = courseSummaryText(meta) + ' · 🛣️ 실제 도로 경로(왕복) 약 ' + (data.distance / 1000).toFixed(1) + 'km · 약 ' + Math.max(1, Math.round(data.duration / 60)) + '분 (OSRM)';
    } else {
      note.textContent = '🛣️ 실제 도로 경로 · 약 ' + (data.distance / 1000).toFixed(1) + 'km · 약 ' + Math.max(1, Math.round(data.duration / 60)) + '분 (OSRM) · 출발(🏯) → 1번 → … → 도착(🏁)';
    }
  }
  function initAdminCourseMap() {
    var el = document.getElementById('adminCourseMap');
    destroyAdminCourseMap();
    if (!el) return;
    if (!window.L || !window.L.map) {
      el.classList.add('is-nomap');
      el.textContent = '지도 라이브러리를 불러오지 못했어요.';
      return;
    }
    var note = document.getElementById('shCourseMapNote');
    var list = ADMIN_SHUTTLE.course || [];
    var map = window.L.map(el, { zoomControl: false, attributionControl: true, scrollWheelZoom: false, dragging: true });
    window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; OpenStreetMap contributors'
    }).addTo(map);
    ADMIN_SHUTTLE.courseMap = map;
    // 출발·도착: 도장(🏯) — 왕복 코스(도장 → 1번 → … → 마지막 → 도장)
    window.L.marker([DOJO_LAT, DOJO_LNG], {
      icon: window.L.divIcon({ className: 'sh-marker', html: '<div class="sh-pin sh-pin--dojo">🏯</div>', iconSize: [32, 32], iconAnchor: [16, 16] }),
      interactive: false, keyboard: false
    }).addTo(map).bindTooltip((ADMIN_SHUTTLE.direction === 'out' ? '출발·복귀 · 진성검도관' : '출발·도착 · 진성검도관'), { permanent: true, direction: 'top', offset: [0, -16], className: 'sh-pickup-tip' });
    var latlngs = [[DOJO_LAT, DOJO_LNG]];
    // 같은 정류장(합승) 끼리는 마커·경로점을 하나로 묶는다 (배지: 1·2, 툴팁: 이름·장소·예정)
    courseStopBlocks(list).forEach(function (b) {
      var lat = b.lat, lng = b.lng, approx = !!b.approx;
      latlngs.push([lat, lng]);
      var grouped = b.idx.length > 1;
      var badge = b.nums.join('·');
      var size = grouped ? [Math.max(30, 18 + String(badge).length * 8), 30] : [30, 30];
      var icon = window.L.divIcon({
        className: 'sh-marker',
        html: '<div class="sh-pin sh-pin--stop' + (approx ? ' is-approx' : '') + (grouped ? ' is-group' : '') + '">' + esc(badge) + '</div>',
        iconSize: size, iconAnchor: [Math.round(size[0] / 2), 15]
      });
      var tip = '<b>' + esc(badge) + '번 · ' + esc(b.names.join(' · ')) + (approx ? ' (권역 위치)' : '') + '</b>' +
        (b.label ? '<br>📍 ' + esc(b.label) : '') +
        (b.eta ? '<br>예정 ' + esc(b.eta) : '');
      window.L.marker([lat, lng], { icon: icon, keyboard: false }).addTo(map)
        .bindTooltip(tip, { direction: 'top', offset: [0, -14], className: 'sh-pickup-tip', html: true });
    });
    latlngs.push([DOJO_LAT, DOJO_LNG]); // 도장 복귀
    // 먼저 직선(점선)으로 즉시 표시 → 도로 경로를 받으면 실선으로 교체
    ADMIN_SHUTTLE.courseLine = window.L.polyline(latlngs, { color: '#1E3A8A', weight: 3, opacity: .55, dashArray: '5 7' }).addTo(map);
    if (latlngs.length > 2) map.fitBounds(window.L.latLngBounds(latlngs), { padding: [34, 34], maxZoom: 16, animate: false });
    else map.setView([DOJO_LAT, DOJO_LNG], 15);
    setTimeout(function () { try { map.invalidateSize(); } catch (e) { /* noop */ } }, 120);
    if (note) note.textContent = list.length ? '지도 위 번호 순서대로 왕복 경로를 계산 중…' : '탑승 예정 관원이 없어 출발지만 표시해요';
    if (!list.length) return;
    var coordsKey = latlngs.map(function (ll) { return ll[0].toFixed(5) + ',' + ll[1].toFixed(5); }).join(';');
    var seq = ++ADMIN_SHUTTLE.courseRouteSeq;
    var cached = ADMIN_SHUTTLE.courseRouteCache[coordsKey];
    if (cached && cached.coords) { drawOsrmRoute(map, cached, note); return; }
    fetchOsrmRoute(latlngs, true).then(function (data) {
      if (seq !== ADMIN_SHUTTLE.courseRouteSeq) return;
      ADMIN_SHUTTLE.courseRouteCache[coordsKey] = data;
      drawOsrmRoute(map, data, note);
    }).catch(function () {
      if (seq !== ADMIN_SHUTTLE.courseRouteSeq) return;
      var n2 = document.getElementById('shCourseMapNote');
      var meta = ADMIN_SHUTTLE.courseMeta;
      if (n2) n2.textContent = (meta ? courseSummaryText(meta) + ' · ' : '') + '🛣️ 도로 경로를 불러오지 못해 직선(점선)으로 표시합니다 · 왕복 약 ' + straightKm(latlngs).toFixed(1) + 'km';
    });
  }
  function coursePartLabel(part) {
    var s = arriveSlotOf(part);
    return s ? s.label : '';
  }
  function wireCourseToggles(box) {
    $all('[data-course-dir]', box).forEach(function (b) {
      b.addEventListener('click', function () { setCourseDirection(b.getAttribute('data-course-dir')); });
    });
    $all('[data-course-part]', box).forEach(function (b) {
      b.addEventListener('click', function () { setCoursePart(b.getAttribute('data-course-part')); });
    });
  }
  function applyPartTargets() {
    var slot = arriveSlotOf(ADMIN_SHUTTLE.part);
    if (!slot) return;
    ADMIN_SHUTTLE.arriveClass = slot.value; ADMIN_SHUTTLE.arriveTime = slot.arrive;
    ADMIN_SHUTTLE.departClass = slot.value; ADMIN_SHUTTLE.departTime = slot.end;
  }
  function setCourseDirection(dir) {
    if (dir !== 'in' && dir !== 'out') return;
    if (ADMIN_SHUTTLE.direction === dir) return;
    ADMIN_SHUTTLE.direction = dir;
    ADMIN_SHUTTLE.courseDirty = false;
    ADMIN_SHUTTLE.courseMeta = null;
    applyPartTargets();
    renderAdminCourse(true);
  }
  function setCoursePart(part) {
    if (ADMIN_SHUTTLE.part === part) return;
    ADMIN_SHUTTLE.part = part;
    ADMIN_SHUTTLE.courseDirty = false;
    ADMIN_SHUTTLE.courseMeta = null;
    applyPartTargets();
    renderAdminCourse(true);
  }
  function renderAdminCourse(force) {
    var box = $('#adminShuttleCourse');
    if (!box) return;
    var dir = ADMIN_SHUTTLE.direction || 'in';
    var isOut = dir === 'out';
    var dirWord = SHUTTLE_DIR_LABELS[dir] || '등원';
    var rideIds = (ADMIN_SHUTTLE.rows || []).filter(function (r) { return rowRidesToday(r) && inCoursePart(r); })
      .map(function (r) { return r.student_id; }).sort().join(',');
    var curIds = (ADMIN_SHUTTLE.course || []).map(function (c) { return c.student_id; }).sort().join(',');
    if (ADMIN_SHUTTLE.courseDirty && rideIds !== curIds) ADMIN_SHUTTLE.courseDirty = false;
    if (!ADMIN_SHUTTLE.courseDirty) buildCourseFromRows();
    var sig = courseSig();
    if (!force && box.getAttribute('data-sig') === sig) { updateCoursePushHint(); return; }
    box.setAttribute('data-sig', sig);
    box.hidden = false;
    var list = ADMIN_SHUTTLE.course || [];
    var partTxt = ADMIN_SHUTTLE.part === 'all' ? '' : (' · ' + coursePartLabel(ADMIN_SHUTTLE.part));
    var dirSeg = '<div class="sh-course-dir" role="group" aria-label="등원·하원 코스">' +
      '<button type="button" data-course-dir="in" class="' + (dir === 'in' ? 'on' : '') + '" aria-pressed="' + (dir === 'in' ? 'true' : 'false') + '">🚌 등원 코스</button>' +
      '<button type="button" data-course-dir="out" class="' + (dir === 'out' ? 'on' : '') + '" aria-pressed="' + (dir === 'out' ? 'true' : 'false') + '">🏠 하원 코스</button>' +
    '</div>';
    var partSeg = '<div class="sh-course-parts" role="group" aria-label="수업 부 선택">' +
      '<button type="button" data-course-part="all" class="' + (ADMIN_SHUTTLE.part === 'all' ? 'on' : '') + '" aria-pressed="' + (ADMIN_SHUTTLE.part === 'all' ? 'true' : 'false') + '">전체</button>' +
      SHUTTLE_ARRIVE_SLOTS.map(function (s) {
        return '<button type="button" data-course-part="' + s.value + '" class="' + (ADMIN_SHUTTLE.part === s.value ? 'on' : '') + '" aria-pressed="' + (ADMIN_SHUTTLE.part === s.value ? 'true' : 'false') + '">' + esc(s.label) + '</button>';
      }).join('') +
    '</div>';
    if (!list.length) {
      destroyAdminCourseMap();
      ADMIN_SHUTTLE.courseMeta = null;
      box.innerHTML =
        '<div class="sh-course-head">' +
          '<strong>🗺️ 오늘 차량 코스 <span class="sh-course-n">0명</span></strong>' +
          '<button type="button" class="btn-course-auto" id="shCourseAutoBtn">🪄 최단거리 자동 코스</button>' +
        '</div>' + dirSeg + partSeg +
        '<p class="sh-course-empty">' + dirWord + (ADMIN_SHUTTLE.part === 'all' ? '' : ' ' + coursePartLabel(ADMIN_SHUTTLE.part)) + ' 탑승 예정 관원이 없어요</p>';
      wireCourseToggles(box);
      var autoBtnE = $('#shCourseAutoBtn', box);
      if (autoBtnE) autoBtnE.addEventListener('click', autoShortestCourse);
      return;
    }
    // 같은 정류장(합승) 블록 — 코스 목록에서 묶음 표시·칩·ETA 동기화·▲▼ 그룹 이동에 사용
    var blocks = courseStopBlocks(list);
    var blockNo = {}, blockOf = {};
    blocks.forEach(function (b, k) { b.idx.forEach(function (i) { blockNo[i] = k; blockOf[i] = b; }); });
    var targetVal = isOut ? (ADMIN_SHUTTLE.departTime || '17:00') : (ADMIN_SHUTTLE.arriveTime || '15:50');
    var classVal = isOut ? (ADMIN_SHUTTLE.departClass || 'custom') : (ADMIN_SHUTTLE.arriveClass || 'custom');
    var classOpts = SHUTTLE_ARRIVE_SLOTS.map(function (s) {
      return '<option value="' + s.value + '"' + (classVal === s.value ? ' selected' : '') + '>' + esc(s.label) + ' (' + (isOut ? s.end + ' 출발' : s.arrive + ' 도착') + ')</option>';
    }).join('') + '<option value="custom"' + (classVal === 'custom' ? ' selected' : '') + '>직접 입력</option>';
    var controlsHtml =
      '<div class="sh-course-controls sh-course-target" id="shCourseControls">' +
        '<label class="sh-course-arrive"><span>' + (isOut ? '🏫 도장 출발' : '🏫 도장 도착 목표') + '</span>' +
          '<select id="shCourseClass" aria-label="수업 부 선택">' + classOpts + '</select>' +
          '<input type="time" id="shCourseArrive" value="' + esc(targetVal) + '" aria-label="' + (isOut ? '도장 출발 시각' : '도장 도착 목표 시각') + '">' +
        '</label>' +
        '<span class="sh-course-arrive-hint" id="shCourseArriveHint"></span>' +
        (isOut ? '' : '<label class="sh-course-start"><span>출발</span><input type="time" id="shCourseStart" value="' + esc(ADMIN_SHUTTLE.startTime || '15:30') + '" aria-label="코스 출발 시각"></label>') +
      '</div>';
    box.innerHTML =
      '<div class="sh-course-head">' +
        '<strong>🗺️ 오늘 차량 코스 <span class="sh-course-n">' + dirWord + partTxt + ' · ' + list.length + '명</span></strong>' +
        '<button type="button" class="btn-course-auto" id="shCourseAutoBtn">🪄 최단거리 자동 코스</button>' +
      '</div>' + dirSeg + partSeg + controlsHtml +
      '<div class="sh-course-summary" id="shCourseSummary" hidden></div>' +
      '<div class="sh-course-list" id="shCourseList">' +
        list.map(function (c, i) {
          var blk = blockOf[i];
          var shareChip = (blk && blk.idx.length > 1)
            ? '<span class="sh-share-chip">🤝 합승 정류장 (' + esc(blk.names.join(' · ')) + ')</span>'
            : '';
          return '<div class="sh-course-row" data-course-id="' + esc(c.student_id) + '">' +
            '<span class="sh-course-no">' + (i + 1) + '</span>' +
            '<div class="sh-course-who"><strong>' + esc(c.name) + '</strong><small>' + esc([c.route, c.stop, c.shuttle_time ? ('고정 ' + c.shuttle_time) : '', '📅 ' + shuttleDaysText(c.shuttle_days)].filter(Boolean).join(' · ') || '권역 미지정') + '</small></div>' +
            (c.exact ? '<span class="sh-geo-chip">📍 픽업 핀</span>' : '') +
            shareChip +
            '<div class="sh-course-move">' +
              '<button type="button" data-course-up="' + i + '" aria-label="' + esc(c.name) + ' 위로"' + (blockNo[i] === 0 ? ' disabled' : '') + '>▲</button>' +
              '<button type="button" data-course-down="' + i + '" aria-label="' + esc(c.name) + ' 아래로"' + (blockNo[i] === blocks.length - 1 ? ' disabled' : '') + '>▼</button>' +
            '</div>' +
            '<label class="sh-course-eta"><span>' + (isOut ? '하차' : '예정') + '</span>' +
              '<input type="time" data-course-eta="' + i + '" value="' + esc(c.eta_time || '') + '" aria-label="' + esc(c.name) + (isOut ? ' 하차 시각' : ' 예정 시각') + '">' +
            '</label>' +
          '</div>';
        }).join('') +
      '</div>' +
      '<div class="sh-course-map-wrap">' +
        '<div class="sh-course-map" id="adminCourseMap" aria-label="오늘 차량 코스 지도"></div>' +
        '<p class="sh-course-map-note" id="shCourseMapNote"></p>' +
      '</div>' +
      '<div class="sh-course-pushrow">' +
        '<label class="sh-course-pushchk"><input type="checkbox" id="shCoursePushChk"' + (ADMIN_SHUTTLE.notifyPush ? ' checked' : '') + '><span>📣 바뀐 시간 학부모께 푸시 알리기</span></label>' +
        '<span class="sh-course-pushhint" id="shCoursePushHint"></span>' +
      '</div>' +
      '<div class="sh-course-foot">' +
        '<span class="sh-course-info" id="shCourseInfo">순서 ▲▼ 조정 · ' + (isOut ? '하차 ' : '') + '예정 시간 입력 후 저장</span>' +
        '<button type="button" class="btn btn-navy btn-sm" id="shCourseSaveBtn">' + (isOut ? '오늘 하원 코스 저장' : '오늘 등원 코스 저장') + '</button>' +
      '</div>';
    wireCourseToggles(box);
    var classSel = $('#shCourseClass', box);
    var arriveEl = $('#shCourseArrive', box);
    if (classSel) classSel.addEventListener('change', function () {
      var slot = arriveSlotOf(classSel.value);
      if (isOut) {
        ADMIN_SHUTTLE.departClass = classSel.value;
        if (slot) { ADMIN_SHUTTLE.departTime = slot.end; if (arriveEl) arriveEl.value = slot.end; }
      } else {
        ADMIN_SHUTTLE.arriveClass = classSel.value;
        if (slot) { ADMIN_SHUTTLE.arriveTime = slot.arrive; if (arriveEl) arriveEl.value = slot.arrive; }
      }
      ADMIN_SHUTTLE.courseMeta = null;
      box.setAttribute('data-sig', courseSig());
      updateArriveHintUI();
      updateCourseSummaryUI();
    });
    if (arriveEl) arriveEl.addEventListener('change', function () {
      var def = isOut ? '17:00' : '15:50';
      var v = arriveEl.value || def;
      if (hhmmToMin(v) == null) v = def;
      if (isOut) {
        var slotO = null;
        SHUTTLE_ARRIVE_SLOTS.forEach(function (s) { if (s.end === v) slotO = s; });
        ADMIN_SHUTTLE.departTime = v;
        ADMIN_SHUTTLE.departClass = slotO ? slotO.value : 'custom';
        if (classSel) classSel.value = ADMIN_SHUTTLE.departClass;
      } else {
        var slot = arriveSlotByTime(v);
        ADMIN_SHUTTLE.arriveTime = v;
        ADMIN_SHUTTLE.arriveClass = slot ? slot.value : 'custom';
        if (classSel) classSel.value = ADMIN_SHUTTLE.arriveClass;
      }
      ADMIN_SHUTTLE.courseMeta = null;
      box.setAttribute('data-sig', courseSig());
      updateArriveHintUI();
      updateCourseSummaryUI();
    });
    var startEl = $('#shCourseStart', box);
    if (startEl) startEl.addEventListener('change', function () {
      ADMIN_SHUTTLE.startTime = startEl.value || '15:30';
      ADMIN_SHUTTLE.courseMeta = null;
      box.setAttribute('data-sig', courseSig());
      updateCourseSummaryUI();
    });
    var pushChk = $('#shCoursePushChk', box);
    if (pushChk) pushChk.addEventListener('change', function () {
      ADMIN_SHUTTLE.notifyPush = !!pushChk.checked;
      updateCoursePushHint();
    });
    $all('[data-course-up]', box).forEach(function (b) {
      b.addEventListener('click', function () { moveCourse(parseInt(b.getAttribute('data-course-up'), 10), -1); });
    });
    $all('[data-course-down]', box).forEach(function (b) {
      b.addEventListener('click', function () { moveCourse(parseInt(b.getAttribute('data-course-down'), 10), 1); });
    });
    $all('[data-course-eta]', box).forEach(function (inp) {
      inp.addEventListener('input', function () {
        var i = parseInt(inp.getAttribute('data-course-eta'), 10);
        if (ADMIN_SHUTTLE.course[i]) ADMIN_SHUTTLE.course[i].eta_time = inp.value || '';
        // 같은 정류장(합승) 관원은 예정 시각을 모두 똑같이 맞춘다
        var blk = blockOf[i];
        if (blk && blk.idx.length > 1) {
          blk.idx.forEach(function (j) {
            if (j === i) return;
            if (ADMIN_SHUTTLE.course[j]) ADMIN_SHUTTLE.course[j].eta_time = inp.value || '';
            var other = box.querySelector('[data-course-eta="' + j + '"]');
            if (other) other.value = inp.value || '';
          });
        }
        ADMIN_SHUTTLE.courseDirty = true;
        ADMIN_SHUTTLE.courseMeta = null;
        box.setAttribute('data-sig', courseSig());
        updateCourseSummaryUI();
      });
    });
    var autoBtn = $('#shCourseAutoBtn', box);
    if (autoBtn) autoBtn.addEventListener('click', autoShortestCourse);
    var saveBtn = $('#shCourseSaveBtn', box);
    if (saveBtn) saveBtn.addEventListener('click', saveAdminCourse);
    updateArriveHintUI();
    initAdminCourseMap();
    updateCourseSummaryUI();
  }
  function updateArriveHintUI() {
    var el = $('#shCourseArriveHint');
    if (!el) return;
    if ((ADMIN_SHUTTLE.direction || 'in') === 'out') {
      var slotO = arriveSlotOf(ADMIN_SHUTTLE.departClass);
      el.textContent = slotO
        ? ('수업 종료 시각 · ' + slotO.label + ' 종료')
        : ('목표 ' + (ADMIN_SHUTTLE.departTime || '17:00') + ' 출발 · 수업 시간 직접 선택');
      return;
    }
    var slot = arriveSlotOf(ADMIN_SHUTTLE.arriveClass);
    el.textContent = slot
      ? ('수업 10분 전 · ' + slot.label + ' 시작')
      : ('목표 ' + (ADMIN_SHUTTLE.arriveTime || '15:50') + ' 도착 · 수업 시간 직접 선택');
  }
  function moveCourse(i, dir) {
    var list = ADMIN_SHUTTLE.course || [];
    if (i < 0 || i >= list.length) return;
    var blocks = courseStopBlocks(list);
    var bi = -1;
    for (var k = 0; k < blocks.length; k++) if (blocks[k].idx.indexOf(i) >= 0) { bi = k; break; }
    if (bi < 0) return;
    var bj = bi + dir;
    if (bj < 0 || bj >= blocks.length) return;
    // 합승 정류장 블록을 통째로 맞바꿔 순서를 바꾼다 (같은 정류장은 떨어지지 않는다)
    var order = [];
    blocks.forEach(function (b, k) { order[(k === bi) ? bj : (k === bj ? bi : k)] = b.idx; });
    var next = [];
    order.forEach(function (idxs) { idxs.forEach(function (x) { if (list[x]) next.push(list[x]); }); });
    ADMIN_SHUTTLE.course = next;
    ADMIN_SHUTTLE.courseDirty = true;
    renderAdminCourse(true);
  }
  function autoShortestCourse() {
    var list0 = ADMIN_SHUTTLE.course || [];
    if (!list0.length) { showToast('탑승 예정 관원이 없어요'); return; }
    if (ADMIN_SHUTTLE.geocoding) return;
    ADMIN_SHUTTLE.geocoding = true;
    var dir = ADMIN_SHUTTLE.direction || 'in';
    var isOut = dir === 'out';
    var targetMin = isOut ? departTargetMin() : arriveTargetMin();
    var targetTxt = minToHHMM(targetMin);
    if (isOut) ADMIN_SHUTTLE.departTime = targetTxt; else ADMIN_SHUTTLE.arriveTime = targetTxt;
    var autoBtn0 = $('#shCourseAutoBtn');
    if (autoBtn0) { autoBtn0.disabled = true; autoBtn0.textContent = '🪄 최단거리 계산 중…'; }
    var items = list0.slice();

    // 1) 좌표 확인: 저장 좌표 → Nominatim 지오코딩 → 권역 좌표 → 도장 (Nominatim 은 초당 1회 이하로 순차 요청)
    function stepCoords(i, out) {
      if (i >= items.length) return Promise.resolve(out);
      var it = items[i];
      if (it.lat != null && it.lng != null) {
        out.push({ lat: it.lat, lng: it.lng, exact: !!it.exact });
        return stepCoords(i + 1, out);
      }
      return geocodeStop(it.route, it.stop).then(function (res) {
        var g = res && res.hit;
        if (g) {
          out.push({ lat: g.lat, lng: g.lng, exact: true });
        } else {
          var rc = routeCoord(it.route) || [DOJO_LAT, DOJO_LNG];
          out.push({ lat: rc[0], lng: rc[1], exact: false });
        }
        if (res && res.requested && i + 1 < items.length) {
          return new Promise(function (resolve) { setTimeout(resolve, 1100); }).then(function () { return stepCoords(i + 1, out); });
        }
        return stepCoords(i + 1, out);
      });
    }

    stepCoords(0, []).then(function (coords) {
      var n = items.length;
      // 2) 같은 정류장(합승) 끼리 먼저 묶는다 — 좌표 직선 50m 이내 또는 공백 제거한 장소명 동일
      var stopParent = [];
      for (var i = 0; i < n; i++) stopParent[i] = i;
      function sfind(x) { while (stopParent[x] !== x) { stopParent[x] = stopParent[stopParent[x]]; x = stopParent[x]; } return x; }
      for (var i = 0; i < n; i++) {
        for (var j = i + 1; j < n; j++) {
          var ai = { stop: items[i].stop, lat: coords[i].lat, lng: coords[i].lng };
          var aj = { stop: items[j].stop, lat: coords[j].lat, lng: coords[j].lng };
          if (!sameShuttleStop(ai, aj)) continue;
          var ri = sfind(i), rj = sfind(j);
          if (ri !== rj) stopParent[rj] = ri;
        }
      }
      var stops = [], stopByRoot = {};
      for (var i = 0; i < n; i++) {
        var r = sfind(i);
        if (!stopByRoot[r]) {
          stopByRoot[r] = { members: [], lat: coords[i].lat, lng: coords[i].lng, exact: !!coords[i].exact };
          stops.push(stopByRoot[r]);
        }
        var st = stopByRoot[r];
        st.members.push(i);
        if (coords[i].exact && !st.exact) { st.lat = coords[i].lat; st.lng = coords[i].lng; st.exact = true; }
      }
      var m = stops.length; // 정류장(합승 그룹) 수
      var start = { lat: DOJO_LAT, lng: DOJO_LNG };
      var dist = function (a, b) { return haversineKm(a.lat, a.lng, b.lat, b.lng); };
      // 3) 정류장 단위 Nearest-Neighbor 초기 경로 → 2-opt 개선 (도장 출발 · 열린 경로)
      var remaining = [];
      for (var i = 0; i < m; i++) remaining.push(i);
      var order = []; var cur = start;
      while (remaining.length) {
        var bi = 0, bd = Infinity;
        for (var k = 0; k < remaining.length; k++) {
          var dd = dist(cur, stops[remaining[k]]);
          if (dd < bd) { bd = dd; bi = k; }
        }
        var pick = remaining.splice(bi, 1)[0];
        order.push(pick); cur = stops[pick];
      }
      function totalLen(ord) {
        var t = 0, prev = start;
        for (var x = 0; x < ord.length; x++) { t += dist(prev, stops[ord[x]]); prev = stops[ord[x]]; }
        return t;
      }
      var best = totalLen(order);
      var improved = true, guard = 0;
      while (improved && guard < 50) {
        improved = false; guard++;
        for (var a = 0; a < m - 1; a++) {
          for (var b = a + 1; b < m; b++) {
            var cand = order.slice(0, a).concat(order.slice(a, b + 1).reverse(), order.slice(b + 1));
            var len = totalLen(cand);
            if (len + 1e-9 < best) { order = cand; best = len; improved = true; }
          }
        }
      }
      // 4) 왕복 경로(도장 → 1번 정류장 → … → 마지막 정류장 → 도장): OSRM 구간 duration 우선 · 실패 시 Haversine 시속 25km fallback
      var routePts = [[DOJO_LAT, DOJO_LNG]];
      order.forEach(function (idx) { routePts.push([stops[idx].lat, stops[idx].lng]); });
      routePts.push([DOJO_LAT, DOJO_LNG]);
      var coordsKey = routePts.map(function (ll) { return ll[0].toFixed(5) + ',' + ll[1].toFixed(5); }).join(';');
      var cached = ADMIN_SHUTTLE.courseRouteCache[coordsKey];
      var routePromise = (cached && cached.legs && cached.legs.length === m + 1 && cached.coords)
        ? Promise.resolve(cached)
        : fetchOsrmRoute(routePts, true).then(function (rt) {
          if (!rt.legs || rt.legs.length !== m + 1) throw new Error('legs mismatch');
          ADMIN_SHUTTLE.courseRouteCache[coordsKey] = rt;
          return rt;
        });
      return routePromise.then(function (rt) {
        return { source: 'osrm', legs: rt.legs, distance: rt.distance };
      }).catch(function () {
        var legs = []; var totalM = 0;
        for (var z = 0; z < routePts.length - 1; z++) {
          var km = haversineKm(routePts[z][0], routePts[z][1], routePts[z + 1][0], routePts[z + 1][1]);
          totalM += km * 1000;
          legs.push({ distance: km * 1000, duration: km / SHUTTLE_FALLBACK_KMH * 3600 });
        }
        return { source: 'fallback', legs: legs, distance: totalM };
      }).then(function (rt) {
        // 5) 등원: 도착 목표 시각에서 거꾸로 역산 / 하원: 도장 출발 시각에서 정방향 계산 — 정류장 단위 이동 + 정차 여유(2분) 1회
        var legMin = rt.legs.map(function (l) { return Math.max(1, Math.round((Number(l.duration) || 0) / 60)); });
        var etaMin = new Array(m);
        var departMin, returnMin = null;
        if (isOut) {
          var t0 = targetMin;
          departMin = targetMin;
          for (var q0 = 0; q0 < m; q0++) {
            t0 += legMin[q0];            // 이전 정류장(또는 도장) → 정류장 q0 이동
            etaMin[q0] = t0;             // 하차 예정 시각
            t0 += SHUTTLE_ETA_DWELL_MIN; // 정류장 정차 여유
          }
          returnMin = t0 + legMin[m];    // 마지막 정류장 → 도장 복귀
        } else {
          var t = targetMin;
          for (var q = m - 1; q >= 0; q--) {
            t -= legMin[q + 1];          // 정류장 q → 다음 정류장(또는 도장) 이동
            etaMin[q] = t;
            t -= SHUTTLE_ETA_DWELL_MIN;  // 정류장 정차 여유
          }
          departMin = t - legMin[0]; // 도장 → 1번 정류장 이동
        }
        var sorted = [];
        order.forEach(function (stopIdx, pos) {
          var st = stops[stopIdx];
          var eta = minToHHMM(etaMin[pos]);
          st.members.forEach(function (idx) {
            var it = items[idx];
            it.lat = st.lat; it.lng = st.lng; it.exact = st.exact;
            it.eta_time = eta; // 같은 정류장(합승) 관원은 모두 완전히 같은 예정 시각
            sorted.push(it);
          });
        });
        var driveMin = legMin.reduce(function (a, b) { return a + b; }, 0);
        var dwellMin = m * SHUTTLE_ETA_DWELL_MIN;
        var totalMin = driveMin + dwellMin;
        ADMIN_SHUTTLE.startTime = minToHHMM(departMin);
        ADMIN_SHUTTLE.courseMeta = isOut ? {
          direction: 'out', depart: minToHHMM(departMin), returnTime: minToHHMM(returnMin),
          source: rt.source, totalKm: rt.distance / 1000, totalMin: totalMin, driveMin: driveMin, dwellMin: dwellMin, dwell: SHUTTLE_ETA_DWELL_MIN,
          stops: m, people: sorted.length
        } : {
          arrive: minToHHMM(targetMin), depart: minToHHMM(departMin),
          source: rt.source, totalKm: rt.distance / 1000, totalMin: totalMin, driveMin: driveMin, dwellMin: dwellMin, dwell: SHUTTLE_ETA_DWELL_MIN,
          stops: m, people: sorted.length
        };
        ADMIN_SHUTTLE.course = sorted;
        ADMIN_SHUTTLE.courseDirty = true;
        ADMIN_SHUTTLE.geocoding = false;
        renderAdminCourse(true);
        var lastEta = sorted.length ? sorted[sorted.length - 1].eta_time : '';
        var sharedN = sorted.length - m;
        var srcTxt = rt.source === 'osrm' ? 'OSRM' : '거리 추정 ' + SHUTTLE_FALLBACK_KMH + 'km/h';
        showToast(isOut
          ? ('🪄 최단거리 하원 코스 완성 · ' + sorted.length + '명 · 정류장 ' + m + '곳' + (sharedN > 0 ? ' (합승 ' + sharedN + '명)' : '') + ' · ' + minToHHMM(departMin) + ' 출발 → ' + lastEta + ' 마지막 하차 → ' + minToHHMM(returnMin) + ' 도장 복귀 (' + srcTxt + ') · 확인 후 오늘 코스 저장')
          : ('🪄 최단거리 코스 완성 · ' + sorted.length + '명 · 정류장 ' + m + '곳' + (sharedN > 0 ? ' (합승 ' + sharedN + '명)' : '') + ' · ' + minToHHMM(departMin) + ' 출발 → ' + lastEta + ' 마지막 픽업 → ' + minToHHMM(targetMin) + ' 도착 (' + srcTxt + ') · 확인 후 오늘 코스 저장'));
      });
    }).catch(function (e) {
      ADMIN_SHUTTLE.geocoding = false;
      var ab = $('#shCourseAutoBtn');
      if (ab) { ab.disabled = false; ab.textContent = '🪄 최단거리 자동 코스'; }
      showToast('최단거리 계산에 실패했습니다: ' + ((e && e.message) || e));
    });
  }
  function saveAdminCourse() {
    if (!sb || !ADMIN.pin) return;
    var dir = ADMIN_SHUTTLE.direction || 'in';
    var isOut = dir === 'out';
    var saveLabel = isOut ? '오늘 하원 코스 저장' : '오늘 등원 코스 저장';
    var list = ADMIN_SHUTTLE.course || [];
    if (!list.length) { showToast('저장할 코스가 없어요'); return; }
    var items = [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      var eta = String(c.eta_time || '').trim();
      if (eta && hhmmToMin(eta) == null) { showToast(c.name + ' 예정 시각을 HH:MM 형식으로 입력해 주세요'); return; }
      items.push({
        student_id: c.student_id, stop_order: i + 1, eta_time: eta || null,
        stop_lat: (c.exact && c.lat != null) ? c.lat : null,
        stop_lng: (c.exact && c.lng != null) ? c.lng : null
      });
    }
    // 부 필터를 고른 경우 그 부 관원만 범위로 넘겨 — 다른 부 관원의 순번·예정 시각은 지우지 않는다
    var scopeIds = ADMIN_SHUTTLE.part === 'all' ? null : (ADMIN_SHUTTLE.rows || []).filter(inCoursePart).map(function (r) { return r.student_id; });
    // 저장 전 DB(shuttle_daily) 예정 시각과 비교해 실제로 바뀐 관원만 뽑아 둔다
    var changed = courseChangedList();
    var willNotify = !!ADMIN_SHUTTLE.notifyPush && changed.length > 0;
    var btn = $('#shCourseSaveBtn');
    if (btn) { btn.disabled = true; btn.textContent = '저장 중…'; }
    rpcCall('instructor_save_shuttle_course', { p_pin: ADMIN.pin, p_ride_date: kstTodayIso(), p_items: items, p_direction: dir, p_scope_ids: scopeIds })
      .then(function (res) {
        ADMIN_SHUTTLE.courseDirty = false;
        var sb2 = $('#shCourseSaveBtn');
        if (sb2) { sb2.disabled = false; sb2.textContent = saveLabel; }
        showToast('🚌 오늘 ' + SHUTTLE_DIR_LABELS[dir] + ' 차량 코스 저장됨 · ' + ((res && res.count) ? res.count : items.length) + '명');
        return loadInstructorShuttle().then(function () {
          if (!willNotify) return null;
          return sendShuttleEtaPushes(changed).then(function (d) {
            if (!d || d.error) {
              showToast('코스는 저장됨 · 학부모 푸시 발송 실패: ' + ((d && d.error) || '알 수 없음'));
              return;
            }
            showToast('📣 바뀐 시간 학부모 푸시 발송 · ' + (d.sent || 0) + '/' + (d.total || 0) + '대' + (d.removed ? ' · 만료 구독 ' + d.removed + '개 정리' : '') + (d.failed ? ' · 실패 ' + d.failed : ''));
          });
        });
      })
      .catch(function (e) {
        showToast('코스를 저장하지 못했습니다: ' + ((e && e.message) || e));
        if (btn) { btn.disabled = false; btn.textContent = saveLabel; }
      });
  }
  function postShuttleLocation(isRunning, lat, lng, silent) {
    if (!sb || !ADMIN.pin) return Promise.resolve(null);
    return rpcCall('instructor_update_shuttle_location', {
      p_pin: ADMIN.pin, p_is_running: !!isRunning,
      p_lat: lat == null ? null : Number(lat), p_lng: lng == null ? null : Number(lng),
      p_route_label: null
    }).then(function (row) {
      if (row) { ADMIN_SHUTTLE.live = row; if (lat != null) ADMIN_SHUTTLE.lastSentAt = Date.now(); }
      if (!silent) renderAdminShuttle();
      return row;
    }).catch(function (e) {
      if (!silent) showToast('위치 전송 실패: ' + ((e && e.message) || e));
      return null;
    });
  }
  function requestShuttleWakeLock() {
    try {
      if (navigator.wakeLock && navigator.wakeLock.request) {
        navigator.wakeLock.request('screen').then(function (lock) {
          ADMIN_SHUTTLE.wakeLock = lock;
          lock.addEventListener('release', function () { ADMIN_SHUTTLE.wakeLock = null; });
        }).catch(function () { /* noop */ });
      }
    } catch (e) { /* noop */ }
  }
  function releaseShuttleWakeLock() {
    if (ADMIN_SHUTTLE.wakeLock && ADMIN_SHUTTLE.wakeLock.release) { try { ADMIN_SHUTTLE.wakeLock.release(); } catch (e) { /* noop */ } }
    ADMIN_SHUTTLE.wakeLock = null;
  }
  function onShuttlePos(pos) {
    if (!ADMIN_SHUTTLE.tracking) return;
    var lat = pos.coords.latitude, lng = pos.coords.longitude;
    var now = Date.now();
    var changed = ADMIN_SHUTTLE.sentLat == null || ADMIN_SHUTTLE.sentLng == null ||
      Math.abs(lat - ADMIN_SHUTTLE.sentLat) > 0.00005 || Math.abs(lng - ADMIN_SHUTTLE.sentLng) > 0.00005;
    if (!changed) return;
    if (now - ADMIN_SHUTTLE.lastSentAt < 8000) return;
    ADMIN_SHUTTLE.sentLat = lat; ADMIN_SHUTTLE.sentLng = lng;
    postShuttleLocation(true, lat, lng, true).then(function () { renderAdminShuttle(); });
  }
  function onShuttlePosErr(err) {
    if (!ADMIN_SHUTTLE.tracking) return;
    var msg = (err && err.code === 1)
      ? '위치 권한이 꺼져 있어요. 브라우저에서 위치를 허용해 주세요.'
      : '위치를 확인하지 못했어요. 실내라면 잠시 밖에서 다시 시도해 주세요.';
    showToast(msg);
  }
  function startShuttleTracking() {
    if (!ADMIN.unlocked || !ADMIN.pin) return;
    if (!navigator.geolocation) { showToast('이 브라우저는 위치 기능을 지원하지 않아요'); return; }
    if (ADMIN_SHUTTLE.tracking) return;
    ADMIN_SHUTTLE.tracking = true;
    ADMIN_SHUTTLE.lastSentAt = 0; ADMIN_SHUTTLE.sentLat = null; ADMIN_SHUTTLE.sentLng = null;
    requestShuttleWakeLock();
    postShuttleLocation(true, null, null, true).then(function () { renderAdminShuttle(); });
    ADMIN_SHUTTLE.watchId = navigator.geolocation.watchPosition(onShuttlePos, onShuttlePosErr, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
    renderAdminShuttle();
    showToast('🚌 차량 운행을 시작했습니다 · 위치를 전송합니다');
  }
  function stopShuttleTracking(silent) {
    if (ADMIN_SHUTTLE.watchId != null && navigator.geolocation) {
      try { navigator.geolocation.clearWatch(ADMIN_SHUTTLE.watchId); } catch (e) { /* noop */ }
    }
    ADMIN_SHUTTLE.watchId = null;
    var wasTracking = ADMIN_SHUTTLE.tracking;
    var needStop = wasTracking || !!(ADMIN_SHUTTLE.live && ADMIN_SHUTTLE.live.is_running);
    ADMIN_SHUTTLE.tracking = false;
    releaseShuttleWakeLock();
    if (needStop && sb && ADMIN.pin) {
      rpcCall('instructor_update_shuttle_location', { p_pin: ADMIN.pin, p_is_running: false, p_lat: null, p_lng: null, p_route_label: null })
        .then(function (row) { if (row) ADMIN_SHUTTLE.live = row; renderAdminShuttle(); })
        .catch(function () { renderAdminShuttle(); });
    } else {
      renderAdminShuttle();
    }
    if (!silent && wasTracking) showToast('🚌 차량 운행을 종료했습니다');
  }

  /* ----- 관장님 모드: 관원 간편번호(4자리) 변경 · 새 관원 등록 ----- */
  function saveStudentPin(kidId, pin) {
    var rs = (ADMIN.roster || []).filter(function (x) { return x.id === kidId; })[0];
    if (!rs) return;
    if (pin !== '' && !/^[0-9]{4}$/.test(pin)) { showToast('간편번호는 숫자 4자리로 입력해 주세요'); return; }
    if ((rs.student_pin || '') === pin) { showToast('바뀐 간편번호가 없습니다'); return; }
    rpcCall('instructor_update_student', { p_pin: ADMIN.pin, p_student_id: kidId, p_patch: { student_pin: pin } })
      .then(function () {
        showToast(rs.name + ' 간편번호 ' + (pin ? '저장됨 · 이름 + 번호 로그인 가능' : '해제됨'));
        return adminRefreshRoster();
      })
      .catch(function (e) { showToast(e.message); adminRefreshRoster(); });
  }

  function akRouteValue() {
    var sel = $('#akShuttleRoute');
    var custom = $('#akShuttleRouteCustom');
    if (!sel) return '';
    if (sel.value === '__custom__') return String((custom && custom.value) || '').trim();
    return String(sel.value || '').trim();
  }
  function syncAkRouteUI() {
    var sel = $('#akShuttleRoute');
    var wrap = $('#akShuttleRouteCustomWrap');
    if (!sel || !wrap) return;
    wrap.hidden = sel.value !== '__custom__';
  }
  function akDaysValue() {
    return $all('#akShuttleDays input[type="checkbox"]').filter(function (c) { return c.checked; }).map(function (c) { return c.value; });
  }
  function akGeoLookup() {
    var stopTxt = (($('#akShuttleStop') && $('#akShuttleStop').value) || '').trim();
    var routeTxt = akRouteValue();
    var msgEl = $('#akShuttleGeoMsg');
    var btn = $('#akShuttleGeoBtn');
    if (stopTxt.length < 2) { setGeoMsg(msgEl, '📍 픽업 장소를 먼저 입력해 주세요', true); return; }
    var qKey = routeTxt + '|' + stopTxt;
    if (btn) btn.disabled = true;
    setGeoMsg(msgEl, '위치 찾는 중…', false);
    geocodeAddress(stopTxt, routeTxt).then(function (hit) {
      if (btn) btn.disabled = false;
      if (hit) {
        ADDKID_GEO = { lat: hit.lat, lng: hit.lng, label: hit.label, query: qKey };
        setGeoMsg(msgEl, '📍 지도 반영됨 · ' + hit.label + (hit.address ? ' (' + hit.address + ')' : ''), false);
      } else {
        ADDKID_GEO = { lat: null, lng: null, label: '', query: qKey };
        setGeoMsg(msgEl, '⚠️ 위치를 찾지 못했어요 — 주소를 더 구체적으로 적어 주세요', true);
      }
    });
  }

  function handleAddKidSubmit(e) {
    e.preventDefault();
    var msgEl = $('#addKidMsg');
    function fail(msg) { if (msgEl) { msgEl.textContent = msg; msgEl.hidden = false; } showToast(msg); }
    if (msgEl) msgEl.hidden = true;
    var name = ($('#akName').value || '').trim();
    var pin = ($('#akPin').value || '').replace(/\D/g, '');
    if (!name) { fail('관원 이름을 입력해 주세요'); $('#akName').focus(); return; }
    if (pin && !/^[0-9]{4}$/.test(pin)) { fail('간편번호는 숫자 4자리로 입력해 주세요'); $('#akPin').focus(); return; }
    if (!sb || !ADMIN.unlocked) { fail('서버 연결 후 관장님 모드에서 등록할 수 있습니다'); return; }
    var klass = $('#akClass').value;
    var gradeVal = ($('#akGrade').value || '').trim();
    if (klass === '성인부' && !gradeVal) gradeVal = '성인부';
    var patch = {
      name: name,
      grade: gradeVal,
      class_name: klass,
      class_time: ($('#akTime').value || '').trim(),
      rank: $('#akRank').value,
      parent_name: ($('#akParent').value || '').trim(),
      parent_phone: ($('#akPhone').value || '').trim(),
      student_phone: ($('#akStudentPhone').value || '').trim()
    };
    if (pin) patch.student_pin = pin;
    var routeVal = akRouteValue();
    var stopVal = (($('#akShuttleStop') && $('#akShuttleStop').value) || '').trim();
    var daysVal = akDaysValue();
    patch.shuttle_use = !!($('#akShuttleUse') && $('#akShuttleUse').checked);
    patch.shuttle_route = routeVal;
    patch.shuttle_stop = stopVal;
    patch.shuttle_time = ($('#akShuttleTime') && $('#akShuttleTime').value) || '';
    patch.shuttle_days = daysVal;
    patch.shuttle_lat = null;
    patch.shuttle_lng = null;
    var btn = e.target.querySelector('button[type="submit"]');
    var akG = document.querySelector('#addKidForm input[name="akGender"]:checked');
    var akGender = akG ? akG.value : '';
    function submit(lat, lng) {
      patch.shuttle_lat = lat;
      patch.shuttle_lng = lng;
      if (btn) btn.disabled = true;
      rpcCall('instructor_add_student', { p_pin: ADMIN.pin, p_patch: patch, p_gender: akGender || null }).then(function (row) {
        showToast('👏 ' + row.name + ' 등록 완료 · 간편번호 ' + row.student_pin + (lat != null ? ' · 📍 지도 반영' : ''));
        e.target.reset();
        ADDKID_GEO = { lat: null, lng: null, label: '', query: '' };
        syncAddKidClassUI();
        syncAkRouteUI();
        setGeoMsg($('#akShuttleGeoMsg'), '', false);
        $all('#akShuttleDays input[type="checkbox"]').forEach(function (c) { c.checked = true; });
        return adminRefreshRoster();
      }).catch(function (err) {
        fail('등록 실패: ' + ((err && err.message) || err));
      }).then(function () { if (btn) btn.disabled = false; });
    }
    if (!stopVal) { submit(null, null); return; }
    var qKey = routeVal + '|' + stopVal;
    if (ADDKID_GEO.query === qKey && ADDKID_GEO.lat != null) { submit(ADDKID_GEO.lat, ADDKID_GEO.lng); return; }
    var msgEl2 = $('#akShuttleGeoMsg');
    if (btn) btn.disabled = true;
    setGeoMsg(msgEl2, '위치 찾는 중…', false);
    geocodeAddress(stopVal, routeVal).then(function (hit) {
      if (btn) btn.disabled = false;
      if (hit) {
        ADDKID_GEO = { lat: hit.lat, lng: hit.lng, label: hit.label, query: qKey };
        setGeoMsg(msgEl2, '📍 지도 반영됨 · ' + hit.label, false);
        submit(hit.lat, hit.lng);
      } else {
        setGeoMsg(msgEl2, '⚠️ 위치를 찾지 못해 주소만 등록합니다', true);
        submit(null, null);
      }
    });
  }

  /* ----- 새 관원 등록: 성인부 선택 시 학년 자동·연락처 라벨 전환 ----- */
  function syncAddKidClassUI() {
    var sel = $('#akClass');
    if (!sel) return;
    var adult = sel.value === '성인부';
    var grade = $('#akGrade');
    var gradeLabel = $('#akGradeLabel');
    var parentLabel = $('#akParentLabel');
    var phoneLabel = $('#akPhoneLabel');
    var time = $('#akTime');
    if (gradeLabel) gradeLabel.innerHTML = adult ? '학년 <em>성인부 자동</em>' : '학년';
    if (grade) {
      if (adult) {
        if (grade.value !== '성인부') grade.setAttribute('data-prev', grade.value || '');
        grade.value = '성인부';
        grade.placeholder = '성인부';
      } else if (grade.value === '성인부') {
        grade.value = grade.getAttribute('data-prev') || '';
        grade.placeholder = '예) 초1';
      }
    }
    if (parentLabel) parentLabel.innerHTML = adult ? '보호자 이름 <em>선택</em>' : '학부모 이름 <em>선택</em>';
    if (phoneLabel) phoneLabel.innerHTML = adult ? '보호자/비상 연락처 <em>선택</em>' : '학부모 연락처 <em>선택</em>';
    var studentPhoneLabel = $('#akStudentPhoneLabel');
    if (studentPhoneLabel) studentPhoneLabel.innerHTML = adult
      ? '관원(본인) 연락처 <em>선택 — 본인 휴대폰</em>'
      : '아이 연락처 <em>선택 — 아이가 휴대폰이 있는 경우</em>';
    if (time) time.placeholder = adult ? '예) 20:00 – 21:30' : '예) 16:00 – 17:00';
  }

  /* ----- 관장님 모드: 새 일정 등록 · 일정별 참가 신청 현황 ----- */
  /* ----- 관장님 모드: 새 공지사항 등록 · 등록된 공지 관리 ----- */
  function handleAddNoticeSubmit(e) {
    e.preventDefault();
    var msgEl = $('#addNoticeMsg');
    function fail(msg) { if (msgEl) { msgEl.textContent = msg; msgEl.hidden = false; } showToast(msg); }
    if (msgEl) msgEl.hidden = true;
    var title = ($('#anTitle').value || '').trim();
    var bodyText = ($('#anBody').value || '').trim();
    var tag = $('#anTag') ? $('#anTag').value : '안내';
    var date = ($('#anDate').value || '').trim();
    var pinned = $('#anPinned') ? $('#anPinned').checked : false;
    if (!title) { fail('공지 제목을 입력해 주세요'); $('#anTitle').focus(); return; }
    if (!bodyText) { fail('공지 내용을 입력해 주세요'); $('#anBody').focus(); return; }
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) { fail('공지 날짜를 다시 선택해 주세요'); $('#anDate').focus(); return; }
    if (bodyText.length > 4000) { fail('공지 내용은 4,000자 이하로 입력해 주세요'); $('#anBody').focus(); return; }
    if (!sb || !ADMIN.unlocked || !ADMIN.pin) { fail('서버 연결 후 관장님 모드에서 등록할 수 있습니다'); return; }
    var btn = e.target.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    rpcCall('instructor_create_notice', {
      p_pin: ADMIN.pin, p_title: title, p_description: bodyText, p_tag: tag,
      p_notice_date: date || null, p_pinned: pinned
    }).then(function (row) {
      showToast('공지사항 등록 완료 · ' + row.title);
      e.target.reset();
      return loadNoticesFromDB();
    }).catch(function (err) {
      fail('공지사항 등록 실패: ' + ((err && err.message) || err));
    }).then(function () { if (btn) btn.disabled = false; });
  }

  function renderAdminNoticeManage() {
    var box = $('#adminNoticeList');
    if (!box) return;
    var cnt = $('#adminNoticeCount');
    if (cnt) cnt.textContent = NOTICES.length ? NOTICES.length + '건' : '';
    if (!NOTICES.length) { box.innerHTML = '<div class="log-empty">등록된 공지사항이 없습니다. 위에서 첫 공지를 등록해 보세요.</div>'; return; }
    box.innerHTML = NOTICES.map(function (n) {
      return '<div class="anm-row" data-nid="' + esc(n.nid) + '">' +
        '<span class="n-tag ' + esc(n.tag) + '">' + esc(n.tag) + '</span>' +
        (n.pinned ? '<span class="n-pin" aria-label="상단 고정">📌</span>' : '') +
        '<strong>' + esc(n.title) + '</strong>' +
        '<time>' + esc(n.date ? n.date.slice(5).replace('-', '.') : '') + '</time>' +
        '<button type="button" class="anm-del" data-notice-del="' + esc(n.nid) + '" aria-label="' + esc(n.title) + ' 삭제">삭제</button>' +
      '</div>';
    }).join('');
    $all('[data-notice-del]', box).forEach(function (b) {
      b.addEventListener('click', function () { deleteNotice(b.getAttribute('data-notice-del'), b); });
    });
  }

  function deleteNotice(nid, btn) {
    if (!sb || !ADMIN.unlocked || !ADMIN.pin) return;
    var n = NOTICES.filter(function (x) { return String(x.nid) === String(nid); })[0];
    var msg = '공지사항 "' + (n ? n.title : '') + '"을(를) 삭제할까요?';
    if (typeof window.confirm === 'function' && !window.confirm(msg)) return;
    if (btn) btn.disabled = true;
    rpcCall('instructor_delete_notice', { p_pin: ADMIN.pin, p_id: Number(nid) }).then(function () {
      showToast('공지사항을 삭제했습니다');
      return loadNoticesFromDB();
    }).catch(function (err) {
      if (btn) btn.disabled = false;
      showToast('삭제하지 못했습니다: ' + ((err && err.message) || err));
    });
  }

  function syncAddSchedTypeUI() {
    var type = $('#asType');
    if (!type) return;
    var closed = type.value === 'closed';
    var aa = $('#asAllowApply'), lu = $('#asLunch');
    if (aa) { if (closed) aa.checked = false; aa.disabled = closed; }
    if (lu) { if (closed || (aa && !aa.checked)) lu.checked = false; lu.disabled = closed || !!(aa && !aa.checked); }
  }

  /* 시작일을 바꾸면 종료일의 최소값(min)을 시작일로 맞춘다. (종료일 값 자체는 건드리지 않고 제출 시 검사) */
  function syncAddSchedDates() {
    var s = $('#asDate'), e = $('#asEndDate');
    if (!s || !e) return;
    if (s.value) {
      e.min = s.value;
    } else {
      e.removeAttribute('min');
    }
  }

  function handleAddSchedSubmit(e) {
    e.preventDefault();
    var msgEl = $('#addSchedMsg');
    function fail(msg) { if (msgEl) { msgEl.textContent = msg; msgEl.hidden = false; } showToast(msg); }
    if (msgEl) msgEl.hidden = true;
    var title = ($('#asTitle').value || '').trim();
    var date = ($('#asDate').value || '').trim();
    var endDate = ($('#asEndDate') ? ($('#asEndDate').value || '').trim() : '');
    var type = $('#asType').value;
    var feeRaw = ($('#asFee').value || '').replace(/[^0-9]/g, '');
    var fee = feeRaw ? parseInt(feeRaw, 10) : 0;
    if (!title) { fail('대회명(일정명)을 입력해 주세요'); $('#asTitle').focus(); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { fail('시작일을 선택해 주세요'); $('#asDate').focus(); return; }
    if (endDate && !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) { fail('종료일을 다시 선택해 주세요'); $('#asEndDate').focus(); return; }
    if (endDate && endDate < date) { fail('종료일은 시작일보다 빠를 수 없습니다'); $('#asEndDate').focus(); return; }
    if (fee > 10000000) { fail('참가비는 1,000만원 이하로 입력해 주세요'); $('#asFee').focus(); return; }
    if (!sb || !ADMIN.unlocked || !ADMIN.pin) { fail('서버 연결 후 관장님 모드에서 등록할 수 있습니다'); return; }
    var allowApply = $('#asAllowApply').checked && type !== 'closed';
    var lunchOption = $('#asLunch').checked && allowApply;
    var btn = e.target.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    rpcCall('instructor_add_schedule', {
      p_pin: ADMIN.pin, p_title: title, p_event_date: date, p_event_type: type,
      p_time_text: ($('#asTime').value || '').trim(),
      p_place: ($('#asPlace').value || '').trim(),
      p_description: ($('#asDesc').value || '').trim(),
      p_allow_apply: allowApply, p_entry_fee: fee, p_lunch_option: lunchOption,
      p_event_end_date: endDate && endDate !== date ? endDate : null
    }).then(function (row) {
      showToast('일정 등록 완료 · ' + row.title);
      e.target.reset();
      if ($('#asAllowApply')) $('#asAllowApply').checked = true;
      syncAddSchedTypeUI();
      syncAddSchedDates();
      return loadNoticesFromDB();
    }).then(function () {
      return loadScheduleApplications();
    }).catch(function (err) {
      fail('일정 등록 실패: ' + ((err && err.message) || err));
    }).then(function () { if (btn) btn.disabled = false; });
  }

  function loadScheduleApplications() {
    if (!sb || !ADMIN.pin || !ADMIN.unlocked) return Promise.resolve();
    return rpcCall('instructor_schedule_applications', { p_pin: ADMIN.pin, p_schedule_id: null }).then(function (data) {
      ADMIN.schedApps = Array.isArray(data) ? data : [];
      renderScheduleApps();
    }).catch(function () { /* noop */ });
  }

  function renderScheduleApps() {
    var box = $('#scheduleAppsList');
    if (!box) return;
    var todayIso = isoDate(todayDate());
    var evs = (EVENTS || []).filter(function (ev) { return ev && ev.id && ev.allowApply && evUpcoming(ev, todayIso); })
      .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    var apps = ADMIN.schedApps || [];
    var by = {};
    apps.forEach(function (a) { (by[a.schedule_id] = by[a.schedule_id] || []).push(a); });
    var cntEl = $('#schedAppsCount');
    if (cntEl) cntEl.textContent = apps.length ? '신청 ' + apps.length + '명' : '';
    if (!evs.length) {
      box.innerHTML = '<div class="log-empty">참가 신청을 받는 예정 일정이 없습니다. 위 “새 일정 등록”에서 일정을 만들고 “참가 신청 받기”를 체크해 주세요.</div>';
      return;
    }
    box.innerHTML = evs.map(function (ev) {
      var rows = (by[ev.id] || []).slice().sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
      var lunchCnt = rows.filter(function (r) { return r.lunch_requested; }).length;
      var feeSum = rows.length * (Number(ev.entryFee) || 0);
      var head = '<div class="sag-head">' +
        '<div class="sag-title"><strong>' + esc(ev.title) + '</strong>' +
          '<small>' + esc(evLongRangeText(ev)) +
          (ev.entryFee > 0 ? ' · 참가비 ' + esc(fmtFee(ev.entryFee)) : '') +
          (ev.lunchOption ? ' · 🍱 도시락' : '') + '</small></div>' +
        '<div class="sag-totals"><span>신청 <b>' + rows.length + '</b>명</span>' +
          (ev.lunchOption ? '<span>🍱 <b>' + lunchCnt + '</b>개</span>' : '') +
          (ev.entryFee > 0 ? '<span>참가비 합계 <b>' + feeSum.toLocaleString('ko-KR') + '원</b></span>' : '') + '</div>' +
      '</div>';
      var list = rows.length ? '<ul class="sag-rows">' + rows.map(function (r) {
        var tel = phoneDigits(r.phone);
        var stel = phoneDigits(r.student_phone);
        var sagAdult = isAdultFields(r.class_name, r.grade);
        var contactHtml = (tel ? '<a href="tel:' + esc(tel) + '">📞 ' + (sagAdult ? '보호자/비상 ' : '학부모 ') + esc(phoneFmt(r.phone)) + '</a>' : '') +
          (stel ? '<a class="is-student" href="tel:' + esc(stel) + '">📞 ' + (sagAdult ? '관원(본인) ' : '관원 ') + esc(phoneFmt(r.student_phone)) + '</a>' : '');
        if (!contactHtml) contactHtml = '연락처 없음';
        return '<li class="sag-row">' +
          '<div class="sag-who"><strong>' + esc(r.name) + '</strong>' +
            '<span class="sag-tag">' + esc(r.class_name || '') + (r.rank ? ' · ' + esc(r.rank) : '') + '</span>' +
            (r.lunch_requested ? '<span class="sag-lunch">🍱 도시락 신청</span>' : '') + '</div>' +
          '<div class="sag-contact">' + contactHtml + '</div>' +
          (r.note ? '<div class="sag-note">' + esc(r.note) + '</div>' : '') +
        '</li>';
      }).join('') + '</ul>' : '<div class="sag-empty">아직 신청자가 없습니다.</div>';
      return '<div class="sag-group" data-sid="' + esc(ev.id) + '">' + head + list + '</div>';
    }).join('');
  }

  /* ----- 관장님 모드: 성인부 유단자 푸시 발송 (send-push · mode adult_dan) ----- */
  function handleAdultPushSubmit(e) {
    e.preventDefault();
    var msgEl = $('#adultPushMsg');
    function fail(msg) { if (msgEl) { msgEl.textContent = msg; msgEl.hidden = false; } showToast(msg); }
    if (msgEl) msgEl.hidden = true;
    var title = ($('#apTitle').value || '').trim();
    var bodyText = ($('#apBody').value || '').trim();
    if (!title) { fail('제목을 입력해 주세요'); $('#apTitle').focus(); return; }
    if (!bodyText) { fail('내용을 입력해 주세요'); $('#apBody').focus(); return; }
    if (!sb || !ADMIN.unlocked || !ADMIN.pin) { fail('서버 연결 후 관장님 모드에서 보낼 수 있습니다'); return; }
    var btn = e.target.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    sb.functions.invoke('send-push', { body: { pin: ADMIN.pin, mode: 'adult_dan', title: title, body: bodyText } })
      .then(function (res) {
        if (res.error) {
          var p = res.error.context && typeof res.error.context.json === 'function'
            ? res.error.context.json().catch(function () { return null; })
            : Promise.resolve(null);
          return p.then(function (b) { throw new Error((b && b.error) || res.error.message || '발송에 실패했습니다.'); });
        }
        var d = res.data || {};
        if (d.error) throw new Error(d.error);
        if (!d.students) showToast('성인부 유단자 관원이 없어 보내지 않았습니다');
        else if (!d.total) showToast('성인부 유단자 ' + d.students + '명 · 알림을 켠 기기가 없어 발송 0건');
        else showToast('성인부 유단자에게 푸시 발송 · ' + d.sent + '/' + d.total + '대' + (d.removed ? ' · 만료 구독 ' + d.removed + '개 정리' : '') + (d.failed ? ' · 실패 ' + d.failed : ''));
        e.target.reset();
      })
      .catch(function (err) { fail('푸시 발송 실패: ' + ((err && err.message) || err)); })
      .then(function () { if (btn) btn.disabled = false; });
  }

  function loadInquiries() {
    if (!sb || !ADMIN.pin) return Promise.resolve();
    return rpcCall('instructor_inquiries', { p_pin: ADMIN.pin }).then(function (data) {
      ADMIN.inquiries = Array.isArray(data) ? data : [];
      renderInquiries();
      if (ui.tab === 'admin' && ui.adminSec === 'dash') renderDirectorDashboard();
    }).catch(function () { /* noop */ });
  }

  function renderInquiries() {
    var box = $('#inquiryList');
    if (!box) return;
    var list = ADMIN.inquiries || [];
    var cEl = $('#inquiryCount');
    if (cEl) cEl.textContent = list.length ? list.length + '건' : '';
    if (!list.length) {
      box.innerHTML = '<div class="log-empty">아직 접수된 문의가 없습니다. 홈페이지 체험·입관 문의 폼으로 접수된 내용이 여기에 표시됩니다.</div>';
      return;
    }
    box.innerHTML = list.map(function (q) {
      var stTxt = q.status === 'new' ? '새 문의' : q.status === 'contacted' ? '연락 완료' : '종료';
      var tel = String(q.phone || '').replace(/[^0-9+]/g, '');
      var btn = q.status === 'new'
        ? '<button type="button" class="btn btn-ghost btn-sm" data-inq="' + q.id + '" data-st="contacted">연락 완료로 표시</button>'
        : (q.status === 'contacted' ? '<button type="button" class="btn btn-ghost btn-sm" data-inq="' + q.id + '" data-st="closed">종료로 표시</button>' : '');
      return '<div class="inquiry-item ' + esc(q.status || 'new') + '">' +
        '<div class="iq-top"><strong>' + esc(q.name) + '</strong><span class="iq-chip">' + stTxt + '</span><time>' + esc(q.createdAt || '') + '</time></div>' +
        '<div class="iq-meta"><a href="tel:' + esc(tel) + '">' + esc(q.phone || '') + '</a>' + (q.who ? ' · ' + esc(q.who) : '') + '</div>' +
        (q.message ? '<p class="iq-msg">' + esc(q.message) + '</p>' : '') +
        '<div class="iq-actions">' + btn + '</div>' +
      '</div>';
    }).join('');
    $all('[data-inq]', box).forEach(function (b) {
      b.addEventListener('click', function () {
        rpcCall('instructor_set_inquiry_status', { p_pin: ADMIN.pin, p_id: Number(b.getAttribute('data-inq')), p_status: b.getAttribute('data-st') })
          .then(loadInquiries)
          .catch(function (e) { showToast(e.message); });
      });
    });
  }

  function unlockAdmin(pin) {
    var msgEl = $('#adminLockMsg');
    if (msgEl) msgEl.hidden = true;
    function ok(role) {
      ADMIN.unlocked = true;
      ADMIN.pin = pin;
      ADMIN.role = role === 'shuttle' ? 'shuttle' : 'director';
      if (ADMIN.role === 'director') { ADMIN.name = ADMIN.name || DIRECTOR_NAME; ui.adminSec = 'dash'; }
      var inp = $('#adminPinInput'); if (inp) inp.value = '';
      showToast(ADMIN.role === 'shuttle' ? '🚌 차량실장님 모드로 잠금이 해제되었습니다' : ('🥋 ' + (ADMIN.name || DIRECTOR_NAME) + ' 관장님 — 대시보드가 열렸습니다'));
      updateDirectorSwitchUI();
      if (sb) {
        if (ADMIN.role === 'shuttle') {
          renderAdmin();
        } else {
          Promise.all([adminRefreshRoster(), loadInquiries(), loadJoinRequests()]).then(function () { renderAdmin(); renderUploadKidOptions(); });
          maybeBindDirectorAccount(pin);
        }
      } else {
        renderAdmin();
      }
    }
    function fail(msg) {
      if (msgEl) { msgEl.textContent = msg; msgEl.hidden = false; }
    }
    if (sb) {
      rpcCall('staff_login', { p_pin: pin }).then(function (res) {
        if (res && res.ok) ok(res.role); else fail('PIN이 올바르지 않습니다.');
      }).catch(function (e) { fail('PIN 확인에 실패했습니다: ' + e.message); });
    } else if (pin === '0606') {
      ok('director');
    } else {
      fail('PIN이 올바르지 않습니다.');
    }
  }

  function lockAdmin() {
    if (ADMIN_SHUTTLE.tracking) stopShuttleTracking(true);
    ADMIN.unlocked = false;
    ADMIN.pin = '';
    ADMIN.role = '';
    ADMIN.name = '';
    ADMIN_SHUTTLE.rows = [];
    ADMIN_SHUTTLE.live = null;
    ADMIN.joinReqs = { pending: [], recent: [] };
    ADMIN.joinSig = '';
    ui.adminSec = 'dash';
    renderAdminJoinReqs();
    renderAdmin();
    updateDirectorSwitchUI();
  }

  /* ----- 관장님 모드: 차량실장님 전용 PIN 변경 ----- */
  function saveShuttlePin() {
    var inp = $('#shuttlePinInput');
    var msgEl = $('#shuttlePinMsg');
    var pin = String((inp && inp.value) || '').replace(/\D/g, '');
    if (msgEl) { msgEl.hidden = true; msgEl.classList.remove('is-ok'); }
    function fail(msg) { if (msgEl) { msgEl.textContent = msg; msgEl.hidden = false; } showToast(msg); }
    if (!sb || !ADMIN.unlocked || ADMIN.role !== 'director') { fail('관장님 모드에서만 변경할 수 있습니다'); return; }
    if (!/^[0-9]{4}$/.test(pin)) { fail('차량실장님 PIN은 숫자 4자리로 입력해 주세요'); return; }
    rpcCall('instructor_set_shuttle_pin', { p_pin: ADMIN.pin, p_new_pin: pin }).then(function () {
      if (inp) inp.value = '';
      if (msgEl) { msgEl.textContent = '✅ 차량실장님 전용 PIN이 변경되었습니다'; msgEl.hidden = false; msgEl.classList.add('is-ok'); }
      showToast('🔑 차량실장님 전용 PIN이 변경되었습니다');
    }).catch(function (e) { fail('변경하지 못했습니다: ' + ((e && e.message) || e)); });
  }

  function renderAdminDemo() {
    var now = todayDate();
    $('#adminTodayLabel').textContent = (now.getMonth() + 1) + '월 ' + now.getDate() + '일 (' + WEEK[now.getDay()] + ')';
    var counts = { none: 0, in: 0, out: 0 };
    KID_ORDER.forEach(function (id) { counts[state.attendance[id].status]++; });
    $('#adminSummary').innerHTML =
      '<div class="summary-tile"><strong>' + counts.none + '</strong><span>등원 전</span></div>' +
      '<div class="summary-tile t-in"><strong>' + counts.in + '</strong><span>수련 중</span></div>' +
      '<div class="summary-tile t-out"><strong>' + counts.out + '</strong><span>하원 완료</span></div>';

    var roster = $('#adminRoster');
    var attendBox = $('#attendList');
    if (attendBox) {
      attendBox.innerHTML = KID_ORDER.map(function (id) {
        var k = KIDS[id];
        var a = state.attendance[id];
        var act = adminAttActions(a.status, id);
        return '<article class="roster-card attend-card" data-kid="' + id + '">' +
          '<div class="roster-head"><span class="roster-avatar">' + k.initial + '</span>' +
          '<span class="roster-info"><strong>' + badgeHTML(id, 'is-sm') + '<span>' + k.name + '</span></strong><small>' + k.clsName + ' · ' + k.grade + '</small></span>' + adminAttBadge(a.status) + '</div>' +
          '<div class="roster-times"><span>등원 <b>' + (a.inTime || '–') + '</b></span><span>하원 <b>' + (a.outTime || '–') + '</b></span></div>' +
          '<div class="roster-actions attend-actions">' + act.main +
            '<button type="button" class="btn btn-gold attend-sticker" data-att-give="' + id + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.2 1 5.9L12 17l-5.2 2.8 1-5.9L3.5 9.7l5.9-.8Z"/></svg>칭찬 +1</button>' +
          '</div>' + (act.undo ? '<div class="attend-undo">' + act.undo + '</div>' : '') + '</article>';
      }).join('');
      $all('[data-act]', attendBox).forEach(function (b) {
        b.addEventListener('click', function () { adminAction(b.getAttribute('data-act'), b.getAttribute('data-kid')); });
      });
      $all('[data-att-give]', attendBox).forEach(function (b) {
        b.addEventListener('click', function () { giveSticker(b.getAttribute('data-att-give'), PRAISE_REASONS[0]); });
      });
    }
    var rcEl = $('#rosterCount');
    if (rcEl) rcEl.textContent = '체험 모드 · ' + KID_ORDER.length + '명';
    roster.innerHTML = KID_ORDER.map(function (id) {
      var k = KIDS[id];
      var a = state.attendance[id];
      var lv = levelInfo(id);
      var stk = state.stickers[id] || 0;
      var badge = a.status === 'in' ? '<span class="status-badge in">수련 중</span>' :
                  a.status === 'out' ? '<span class="status-badge out">하원 완료</span>' :
                  '<span class="status-badge none">등원 전</span>';
      var actions = '';
      if (a.status === 'none') {
        actions = '<button type="button" class="btn btn-navy" data-act="in" data-kid="' + id + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 4.5 20 12l-7 7.5"/><path d="M4 12h15"/></svg>등원 처리</button>';
      } else if (a.status === 'in') {
        actions = '<button type="button" class="btn btn-green" data-act="out" data-kid="' + id + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>하원 처리</button>' +
                  '<button type="button" class="btn btn-ghost btn-sm" data-act="undo-in" data-kid="' + id + '">등원 취소</button>';
      } else {
        actions = '<button type="button" class="btn btn-outline-navy" data-act="undo-out" data-kid="' + id + '">하원 취소</button>' +
                  '<button type="button" class="btn btn-ghost btn-sm" data-act="reset-kid" data-kid="' + id + '">처음으로</button>';
      }
      var rankOpts = RANK_OPTIONS.map(function (r) {
        return '<option value="' + r + '"' + (rankOf(id) === r ? ' selected' : '') + '>' + r + '</option>';
      }).join('');
      var reasonOpts = PRAISE_REASONS.map(function (r) {
        return '<option value="' + r + '"' + (ui.reason[id] === r ? ' selected' : '') + '>' + r + '</option>';
      }).join('');
      return '<article class="roster-card is-linked" data-kid="' + id + '">' +
        '<div class="roster-head">' +
          '<span class="roster-avatar">' + k.initial + '</span>' +
          '<span class="roster-info"><strong>' + badgeHTML(id, 'is-sm') + '<span>' + k.name + '</span></strong><small>' + k.clsName + ' · ' + k.grade + ' · 학부모 화면 연동</small></span>' +
          badge +
        '</div>' +
        '<div class="roster-meta">' +
          '<label class="rank-select"><span>급수·단수</span>' +
            '<select data-rank="' + id + '" aria-label="' + k.name + ' 급수·단수 변경">' + rankOpts + '</select>' +
          '</label>' +
          '<div class="roster-sticker"><span>칭찬 스티커</span><strong>★ ' + stk + '</strong><small>Lv.' + lv.level + ' ' + esc(lv.name) + '</small></div>' +
        '</div>' +
        '<div class="roster-times">' +
          '<span>등원 <b>' + (a.inTime || '–') + '</b></span>' +
          '<span>하원 <b>' + (a.outTime || '–') + '</b></span>' +
        '</div>' +
        '<div class="roster-actions">' + actions + '</div>' +
        '<div class="sticker-give">' +
          '<select data-reason="' + id + '" aria-label="' + k.name + ' 칭찬 사유 선택">' + reasonOpts + '</select>' +
          '<button type="button" class="btn btn-gold" data-give="' + id + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.2 1 5.9L12 17l-5.2 2.8 1-5.9L3.5 9.7l5.9-.8Z"/></svg>+ 칭찬 스티커 주기</button>' +
        '</div>' +
      '</article>';
    }).join('');

    $all('[data-act]', roster).forEach(function (b) {
      b.addEventListener('click', function () {
        adminAction(b.getAttribute('data-act'), b.getAttribute('data-kid'));
      });
    });
    $all('[data-rank]', roster).forEach(function (sel) {
      sel.addEventListener('change', function () {
        changeRank(sel.getAttribute('data-rank'), sel.value);
      });
    });
    $all('[data-reason]', roster).forEach(function (sel) {
      sel.addEventListener('change', function () {
        ui.reason[sel.getAttribute('data-reason')] = sel.value;
      });
    });
    $all('[data-give]', roster).forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-give');
        giveSticker(id, ui.reason[id] || PRAISE_REASONS[0]);
      });
    });
  }

  function adminAction(act, kidId) {
    if (sb && ADMIN.unlocked) {
      var actMap = { 'in': 'in', 'out': 'out', 'undo-in': 'undo_in', 'undo-out': 'undo_out', 'reset-kid': 'reset' };
      var ro = (ADMIN.roster || []).filter(function (x) { return x.id === kidId; })[0];
      var nm = ro ? ro.name : '관원';
      var screenWord = ro && isAdultFields(ro.clsName, ro.grade) ? '관원 화면' : '학부모 화면';
      var actTxt = act === 'in' ? ' 등원 처리' : act === 'out' ? ' 하원 처리' : act === 'undo-in' ? ' 등원 취소' : act === 'undo-out' ? ' 하원 취소' : ' 오늘 상태 초기화';
      rpcCall('instructor_attendance_set', { p_pin: ADMIN.pin, p_student_id: kidId, p_action: actMap[act] || act })
        .then(function (res) {
          var extra = '';
          var aw = res && res.attendance_award;
          if (act === 'in' && aw && aw.awarded) {
            extra = ' · ⭐ 출석 스티커 +1' + ((aw.newly_unlocked && aw.newly_unlocked.length) ? ' · 🎉 장비 ' + aw.newly_unlocked.length + '개 해금!' : '');
          }
          showToast(nm + actTxt + extra + ' · ' + screenWord + '에 반영됩니다');
          if (act === 'in' || act === 'out') sendAttendancePush(kidId, act, nm);
          return adminRefreshRoster();
        })
        .then(reloadMyData)
        .catch(function (e) { showToast('처리에 실패했습니다: ' + e.message); });
      return;
    }
    var k = KIDS[kidId];
    var a = state.attendance[kidId];
    var now = fmtNow();
    var demoWord = kidIsAdult(kidId) ? '관원 화면' : '학부모 화면';
    var msg = '';
    if (act === 'in') {
      a.status = 'in'; a.inTime = now; a.outTime = null;
      msg = k.name + ' 등원 처리 · ' + demoWord + '에 반영됐습니다';
    } else if (act === 'out') {
      a.status = 'out'; a.outTime = now;
      msg = k.name + ' 하원 처리 · ' + demoWord + '에 반영됐습니다';
    } else if (act === 'undo-in') {
      a.status = 'none'; a.inTime = null; a.outTime = null;
      msg = k.name + ' 등원을 취소했습니다';
    } else if (act === 'undo-out') {
      a.status = 'in'; a.outTime = null;
      msg = k.name + ' 하원을 취소 · 수련 중으로 바뀌었습니다';
    } else if (act === 'reset-kid') {
      a.status = 'none'; a.inTime = null; a.outTime = null;
      msg = k.name + ' 오늘 상태를 처음으로 되돌렸습니다';
    }
    saveState();
    refreshAll();
    showToast(msg);
  }

  /* 등·하원 처리 직후 학부모/아이 폰으로 웹 푸시 발송 (send-push Edge Function) */
  function sendAttendancePush(kidId, action, nm) {
    if (!sb || !sb.functions || !sb.functions.invoke) return;
    sb.functions.invoke('send-push', {
      body: { pin: ADMIN.pin, student_id: kidId, action: action }
    }).then(function (res) {
      if (res.error || !res.data || res.data.error) return;
      var d = res.data;
      if (d.sent > 0) {
        showToast(nm + (action === 'in' ? ' 등원 처리 · 폰 알림 ' + d.sent + '건 발송' : ' 하원 처리 · 폰 알림 ' + d.sent + '건 발송'));
      }
    }).catch(function () { /* 알림 실패가 등·하원 처리를 막지 않는다 */ });
  }

  /* ----- 급수/단수 변경 · 칭찬 스티커 지급 · 장비 장착 · 레벨업 ----- */
  function changeRank(kidId, rank) {
    if (RANK_OPTIONS.indexOf(rank) < 0) return;
    if (sb && ADMIN.unlocked) {
      var rs = (ADMIN.roster || []).filter(function (x) { return x.id === kidId; })[0];
      if (!rs || rs.rank === rank) return;
      rpcCall('instructor_update_student', { p_pin: ADMIN.pin, p_student_id: kidId, p_patch: { rank: rank } })
        .then(function () {
          showToast(rs.name + ' 급수·단수 변경 · ' + rs.rank + ' → ' + rank);
          return adminRefreshRoster();
        })
        .then(reloadMyData)
        .catch(function (e) { showToast(e.message); adminRefreshRoster(); });
      return;
    }
    var prev = rankOf(kidId);
    if (prev === rank) return;
    state.ranks[kidId] = rank;
    saveState();
    refreshAll();
    showToast(KIDS[kidId].name + ' 급수·단수 변경 · ' + prev + ' → ' + rank);
  }

  function giveSticker(kidId, reason) {
    if (sb && ADMIN.unlocked) {
      var gs = (ADMIN.roster || []).filter(function (x) { return x.id === kidId; })[0];
      if (!gs) return;
      var gtotal = gs.mission_points + 1;
      var gunlocked = (gs.unlocked || ['top']).slice();
      var gnewly = [];
      GEAR.forEach(function (it) { if (gunlocked.indexOf(it.id) < 0 && gtotal >= it.req) { gunlocked.push(it.id); gnewly.push(it); } });
      var glog = [{ date: kstTodayIso(), reason: reason, delta: 1 }].concat(gs.stickerLog || []);
      rpcCall('instructor_update_student', {
        p_pin: ADMIN.pin, p_student_id: kidId,
        p_patch: { mission_points: gtotal, lifetime_points: (gs.lifetime_points || 0) + 1, unlocked_gear: gunlocked, sticker_log: glog }
      }).then(function () {
        if (gnewly.length) {
          var gnames = gnewly.map(function (g) { return "'" + g.name + "'"; }).join(', ');
          showToast('🎉 ' + gs.name + ' ' + gnames + ' 해금! 스티커 ' + gtotal + '개 · 미션·장비 탭에서 장착하세요');
        } else {
          var gnext = null;
          for (var gi = 0; gi < GEAR.length; gi++) { if (gunlocked.indexOf(GEAR[gi].id) < 0) { gnext = GEAR[gi]; break; } }
          showToast(gs.name + ' +1 칭찬 스티커 (' + reason + ') · 총 ' + gtotal + '개' + (gnext ? ' · ' + gnext.name + '까지 ' + (gnext.req - gtotal) + '개' : ' · 모든 장비 해금!'));
        }
        return adminRefreshRoster();
      }).then(reloadMyData).catch(function (e) { showToast(e.message); });
      return;
    }
    var k = KIDS[kidId];
    state.stickers[kidId] = (state.stickers[kidId] || 0) + 1;
    state.lifetime[kidId] = (state.lifetime[kidId] || 0) + 1;
    if (!state.stickerLog[kidId]) state.stickerLog[kidId] = [];
    state.stickerLog[kidId].unshift({ date: isoDate(todayDate()), reason: reason, delta: 1 });
    var newly = syncUnlocks(kidId);
    if (newly.length) state.gearNews[kidId] = true;
    saveState();
    refreshAll();
    var total = state.stickers[kidId];
    if (newly.length) {
      var names = newly.map(function (g) { return "'" + g.name + "'"; }).join(', ');
      showToast('🎉 ' + k.name + ' ' + names + ' 해금! 스티커 ' + total + '개 · 미션·장비 탭에서 장착하세요');
    } else {
      var next = nextGear(kidId);
      showToast(k.name + ' +1 칭찬 스티커 (' + reason + ') · 총 ' + total + '개' + (next ? ' · ' + next.name + '까지 ' + (next.req - total) + '개' : ' · 모든 장비 해금!'));
    }
  }

  function toggleEquip(kidId, gearId) {
    var g = state.gear[kidId];
    var it = gearById(gearId);
    if (!it) return;
    var k = KIDS[kidId];
    if (realMode && sb) {
      if (g.unlocked.indexOf(gearId) < 0) {
        showToast("'" + it.name + "'는 아직 해금 전이에요. 관장님께 칭찬 스티커를 받으면 열려요");
        return;
      }
      if (gearId === 'top' && g.equipped.top) {
        showToast('도복 상의는 기본으로 항상 착용합니다');
        return;
      }
      var equipNext = !g.equipped[gearId];
      var pinMode = PIN_SESSION && !authSession;
      var call = pinMode
        ? rpcCall('student_pin_equip_gear', { p_name: PIN_SESSION.name, p_pin: PIN_SESSION.pin, p_gear_id: gearId, p_equip: equipNext })
        : rpcCall('parent_equip_gear', { p_student_id: kidId, p_gear_id: gearId, p_equip: equipNext });
      call.then(function (row) {
        applyStudentRow(row);
        refreshAll();
        if (ui.tab === 'mission') renderMission();
        showToast(k.name + ' ' + it.name + (equipNext ? ' 장착!' : ' 해제'));
      }).catch(function (e) { showToast(e.message); });
      return;
    }
    if (g.unlocked.indexOf(gearId) < 0) {
      if ((state.stickers[kidId] || 0) < it.req) return;
      g.unlocked.push(gearId);
      saveState();
      refreshAll();
      showToast("'" + it.name + "' 해금 완료! 장착하기를 눌러 착용할 수 있어요");
      return;
    }
    if (gearId === 'top' && g.equipped.top) {
      showToast('도복 상의는 기본으로 항상 착용합니다');
      return;
    }
    g.equipped[gearId] = !g.equipped[gearId];
    saveState();
    refreshAll();
    showToast(k.name + ' ' + it.name + (g.equipped[gearId] ? ' 장착!' : ' 해제'));
  }

  function doLevelUp(kidId) {
    var g = state.gear[kidId];
    if (unlockedCount(kidId) < GEAR_IDS.length) return;
    var k = KIDS[kidId];
    if (realMode && sb) {
      var pinMode = PIN_SESSION && !authSession;
      var call = pinMode
        ? rpcCall('student_pin_level_up', { p_name: PIN_SESSION.name, p_pin: PIN_SESSION.pin })
        : rpcCall('parent_level_up', { p_student_id: kidId });
      call.then(function (row) {
        applyStudentRow(row);
        ui.levelUpFx = kidId;
        ui.logExpanded = false;
        refreshAll();
        if (ui.tab === 'mission') renderMission();
        var nl = state.level[kidId];
        showToast('🎉 ' + k.name + ' Lv.' + nl + ' ' + levelName(nl) + ' 달성! 훈장 ★' + state.stars[kidId] + ' 획득 — 새 장비 도전 시작');
        clearTimeout(levelFxTimer);
        levelFxTimer = setTimeout(function () {
          if (ui.levelUpFx === kidId) {
            ui.levelUpFx = null;
            if (ui.tab === 'mission') renderMission();
          }
        }, 3200);
      }).catch(function (e) { showToast(e.message); });
      return;
    }
    var cyc = state.stickers[kidId] || 0;
    var newLv = (state.level[kidId] || 1) + 1;
    if (!state.levelLog[kidId]) state.levelLog[kidId] = [];
    state.level[ kidId ] = newLv;
    state.stars[kidId] = (state.stars[kidId] || 0) + 1;
    state.levelLog[kidId].unshift({ date: isoDate(todayDate()), from: newLv - 1, to: newLv, name: levelName(newLv), stars: state.stars[kidId], cycleStickers: cyc, total: state.lifetime[kidId] || 0 });
    if (!state.stickerLog[kidId]) state.stickerLog[kidId] = [];
    state.stickerLog[kidId].unshift({ date: isoDate(todayDate()), reason: '레벨업 훈장 · Lv.' + newLv + ' ' + levelName(newLv) + ' 달성', delta: 0, kind: 'level' });
    // 새 레벨 장비 도전을 처음부터 다시 시작 (누적 스티커와 훈장은 기록에 남음)
    state.stickers[kidId] = 0;
    state.gear[kidId] = { unlocked: ['top'], equipped: defaultEquipped() };
    state.gearNews[kidId] = false;
    ui.levelUpFx = kidId;
    ui.logExpanded = false;
    saveState();
    refreshAll();
    showToast('🎉 ' + k.name + ' Lv.' + newLv + ' ' + levelName(newLv) + ' 달성! 훈장 ★' + state.stars[kidId] + ' 획득 — 새 장비 도전 시작');
    clearTimeout(levelFxTimer);
    levelFxTimer = setTimeout(function () {
      if (ui.levelUpFx === kidId) {
        ui.levelUpFx = null;
        if (ui.tab === 'mission') renderMission();
      }
    }, 3200);
  }

  /* ----- 앨범 업로드 폼 ----- */
  var uploadFiles = [];
  function renderUploadChips() {
    var box = $('#upFileList');
    box.innerHTML = uploadFiles.map(function (f) {
      var isVid = f.type.indexOf('video') === 0;
      return '<span class="file-chip' + (isVid ? ' video' : '') + '"><i>' + (isVid ? '영상' : '사진') + '</i><span>' + esc(f.name) + '</span></span>';
    }).join('');
  }
  function resetUploadForm() {
    uploadFiles = [];
    renderUploadChips();
    $('#upFile').value = '';
    $('#upTitle').value = '';
    $('#upComment').value = '';
    $('#upKid').value = '';
    var vu = $('#upVideoUrl');
    if (vu) vu.value = '';
  }

  function handleUploadSubmit(e) {
    e.preventDefault();
    var cls = $('#upClass').value;
    var kidId = $('#upKid').value || null;
    var title = $('#upTitle').value.trim();
    var comment = $('#upComment').value.trim();
    var videoUrl = (($('#upVideoUrl') && $('#upVideoUrl').value) || '').trim();
    if (!comment) {
      showToast('관장님 코멘트를 적어 주세요');
      $('#upComment').focus();
      return;
    }
    if (!title) title = CLASS_LABEL[cls] + ' 오늘의 수련 기록';

    var first = uploadFiles[0];
    var isVideo = !!videoUrl || uploadFiles.some(function (f) { return f.type.indexOf('video') === 0; });
    var todayIso = isoDate(todayDate());

    /* --- 실서버: Storage 'album' 업로드 + instructor_add_album RPC --- */
    if (sb && ADMIN.unlocked) {
      var submitBtn = $('#uploadForm button[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;

      function doInsert(path, url) {
        return rpcCall('instructor_add_album', {
          p_pin: ADMIN.pin,
          p_title: title,
          p_comment: comment,
          p_class: cls,
          p_student_id: kidId || null,
          p_media_type: isVideo ? 'video' : 'photo',
          p_image_path: path || null,
          p_image_url: url || null,
          p_video_url: videoUrl || null,
          p_duration: isVideo && !videoUrl ? '0:18' : null,
          p_taken_on: kstTodayIso()
        });
      }

      var task;
      if (first) {
        var fname = String(first.name || 'file');
        var ext = (fname.indexOf('.') >= 0 ? fname.split('.').pop() : (isVideo ? 'mp4' : 'jpg')).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'jpg';
        var path = todayIso.replace(/-/g, '') + '/' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;
        showToast('업로드 중…');
        task = sb.storage.from('album').upload(path, first, {
          upsert: false,
          contentType: first.type || 'application/octet-stream'
        }).then(function (up) {
          if (up.error) throw new Error(up.error.message);
          var pub = sb.storage.from('album').getPublicUrl(path);
          return doInsert(path, pub.data.publicUrl);
        });
      } else {
        task = doInsert(null, null);
      }

      task.then(function () {
        resetUploadForm();
        ui.albumCls = 'all'; ui.albumDate = 'all';
        loadAlbumFromDB();
        showToast('수련앨범에 등록됐습니다 · 학부모 화면에 바로 반영');
      }).catch(function (err) {
        showToast('앨범 등록 실패: ' + (err.message || err));
      }).then(function () {
        if (submitBtn) submitBtn.disabled = false;
      });
      return;
    }

    /* --- 체험 모드(로컬 미리보기) --- */
    function finish(imageData) {
      var item = {
        id: 'u' + Date.now(),
        type: isVideo ? 'video' : 'photo',
        cls: cls,
        date: todayIso,
        title: title,
        comment: comment,
        scene: 'upload',
        duration: isVideo ? '0:18' : null,
        kid: kidId,
        imageData: imageData || null,
        fileName: first ? first.name : null,
        createdAt: Date.now(),
        isNew: true
      };
      state.customAlbum.unshift(item);
      saveState();
      resetUploadForm();
      state.albumSeen = true;
      saveState();
      renderAlbum();
      $('#albumTabDot').classList.remove('off');
      // 새로 올린 항목이 보이도록 상태 초기화 후 알림
      ui.albumCls = 'all'; ui.albumDate = 'all';
      renderAlbum();
      showToast('수련앨범에 등록됐습니다 · 학부모 화면에 바로 반영');
    }

    if (!isVideo && first && first.size <= 2.5 * 1024 * 1024) {
      var reader = new FileReader();
      reader.onload = function () { finish(reader.result); };
      reader.onerror = function () { finish(null); };
      reader.readAsDataURL(uploadFiles[0]);
    } else {
      finish(null);
    }
  }

  /* =============== 실서버(Supabase) 연동: 데이터 불러오기 · 로그인 · 실시간 =============== */
  function initialOf(name) {
    var n = String(name || '').trim();
    if (!n) return '?';
    var last = n.slice(-1);
    var code = last.charCodeAt(0);
    if (n.length >= 3 && code >= 0xAC00 && code <= 0xD7A3) return last;
    return n.charAt(0).toUpperCase();
  }
  function kstTodayIso() {
    var d = new Date(Date.now() + 9 * 3600 * 1000);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  function kstHM(ts) {
    if (!ts) return null;
    var d = new Date(ts);
    if (isNaN(d.getTime())) return null;
    var k = new Date(d.getTime() + 9 * 3600 * 1000);
    return pad(k.getUTCHours()) + ':' + pad(k.getUTCMinutes());
  }

  function mapNotice(r) {
    var body = Array.isArray(r.body) ? r.body : (r.body ? [String(r.body)] : []);
    return { id: 'n' + r.id, nid: r.id != null ? Number(r.id) : null, tag: r.tag || '안내', date: r.notice_date || '', title: r.title, body: body, pinned: !!r.pinned };
  }
  function mapEvent(r) {
    return {
      id: r.id != null ? Number(r.id) : null,
      date: r.event_date, endDate: (r.event_end_date && r.event_date && r.event_end_date > r.event_date) ? r.event_end_date : null,
      type: r.event_type || 'event', title: r.title,
      time: r.time_text || '', place: r.place || '', desc: r.description || '',
      allowApply: !!r.allow_apply, entryFee: Number(r.entry_fee) || 0, lunchOption: !!r.lunch_option
    };
  }
  function mapAlbum(r) {
    return {
      id: r.id, type: r.media_type || 'photo', cls: r.class_key || 'kids',
      date: r.taken_on, title: r.title, comment: r.comment || '',
      imageData: null, imageUrl: r.image_url || null, videoUrl: r.video_url || null,
      scene: r.scene || 'upload', duration: r.duration || null,
      kid: r.student_id || null, createdAt: r.created_at ? Date.parse(r.created_at) : 0
    };
  }
  function mapStudent(r) {
    return {
      id: r.id, name: r.name, grade: r.grade || '', clsName: r.class_name || '', classTime: r.class_time || '',
      initial: initialOf(r.name), rank: r.rank || '무급',
      dan_acquired_at: r.dan_acquired_at || '', workshop_count: Number(r.workshop_count || 0), workshop_notes: r.workshop_notes || '',
      shuttle_use: !!r.shuttle_use, shuttle_route: r.shuttle_route || '', shuttle_stop: r.shuttle_stop || '', shuttle_time: r.shuttle_time || '',
      shuttleDays: normalizeShuttleDays(r.shuttle_days),
      shuttleLat: (r.shuttle_lat != null && r.shuttle_lat !== '' && isFinite(Number(r.shuttle_lat))) ? Number(r.shuttle_lat) : null,
      shuttleLng: (r.shuttle_lng != null && r.shuttle_lng !== '' && isFinite(Number(r.shuttle_lng))) ? Number(r.shuttle_lng) : null,
      mission_points: r.mission_points || 0, lifetime_points: r.lifetime_points || 0,
      level: r.level || 1, stars: r.stars || 0,
      unlocked: Array.isArray(r.unlocked_gear) ? r.unlocked_gear : ['top'],
      equipped: Object.assign(defaultEquipped(), r.equipped_gear || {}),
      stickerLog: Array.isArray(r.sticker_log) ? r.sticker_log : [],
      levelLog: Array.isArray(r.level_log) ? r.level_log : []
    };
  }

  /* ----- 공지·일정·앨범 (누구나 읽는 공개 데이터) ----- */
  function loadNoticesFromDB() {
    if (!sb) return Promise.resolve();
    return sb.from('notices_schedules').select('*').eq('is_published', true).then(function (res) {
      if (res.error || !res.data) return;
      var notices = res.data.filter(function (r) { return r.kind === 'notice'; })
        .map(mapNotice).sort(function (a, b) {
          if (!!b.pinned !== !!a.pinned) return b.pinned ? 1 : -1;
          return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
        });
      var events = res.data.filter(function (r) { return r.kind === 'schedule'; }).map(mapEvent)
        .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
      NOTICES = notices;
      if (notices.length) LIVE.notices = true;
      EVENTS = events;
      syncHomeBanner();
      syncHomeNextSched();
      renderAdultExamCard();
      if (ui.tab === 'schedule') renderSchedule();
      if (ui.tab === 'notice') renderNotices();
      if (ui.tab === 'admin' && ADMIN.unlocked) { renderScheduleApps(); renderAdminNoticeManage(); if (ui.adminSec === 'dash') renderDirectorDashboard(); }
    });
  }
  function loadAlbumFromDB() {
    if (!sb) return;
    sb.from('album_items').select('*').order('taken_on', { ascending: false }).order('created_at', { ascending: false }).then(function (res) {
      if (res.error || !res.data) return;
      BASE_ALBUM = res.data.map(mapAlbum);
      LIVE.album = true;
      updateAlbumFilterOptions();
      if (ui.tab === 'album') renderAlbum();
    });
  }
  function syncHomeBanner() {
    var banner = document.querySelector('#homeNoticeBanner');
    var n = NOTICES[0];
    if (!n) { if (banner) banner.hidden = true; return; }
    if (banner) banner.hidden = false;
    var el = document.querySelector('#homeNoticeBanner .nb-text strong');
    if (el) el.textContent = n.title;
  }
  function syncHomeNextSched() {
    var el = document.querySelector('#homeNextSchedText');
    if (!el) return;
    var todayIso = isoDate(todayDate());
    var next = EVENTS.filter(function (ev) { return ev && ev.date && evUpcoming(ev, todayIso); })
      .sort(function (a, b) { return a.date < b.date ? -1 : 1; })[0];
    if (!next) { el.textContent = '일정안내 보기'; return; }
    var d = parseISO(next.date);
    el.textContent = (evIsRange(next) ? evRangeText(next) : (d.getMonth() + 1) + '.' + pad(d.getDate())) + ' ' + next.title;
  }
  function openTopNotice() {
    var n = NOTICES[0];
    switchTab('notice', { openId: n ? n.id : null });
  }

  /* ----- 인증 (카카오 OAuth) ----- */
  function authInit() {
    if (!sb) { setAuthUI(); return; }
    sb.auth.getSession().then(function (r) {
      authSession = (r && r.data && r.data.session) ? r.data.session : null;
      afterAuthChange();
    }).catch(function () { setAuthUI(); });
    sb.auth.onAuthStateChange(function (evt, sess) {
      authSession = sess || null;
      if (evt === 'SIGNED_OUT') {
        realMode = false; myChildren = []; dbAttendance = {}; resetJoinState();
        ADMIN.sessionBound = false;
        if (ADMIN.unlocked && ADMIN.pin === DIRECTOR_SESSION_PIN) lockAdmin();
      }
      // 콜백 안에서 다른 Supabase 호출을 바로 하지 않도록 다음 틱에 처리
      setTimeout(function () { afterAuthChange(); }, 0);
    });
  }
  function afterAuthChange() {
    if (authSession) {
      loadMyChildren();
      checkDirectorSession();
    } else if (PIN_SESSION && PIN_SESSION.director) {
      // 새로고침 후에도 '이진성 + 관장님 PIN' 간편 로그인 유지 → 관장님 대시보드
      pinRefresh().then(function (ok) { if (ok) restoreDirectorPinMode(); setAuthUI(); });
      startPinPolling();
    } else if (PIN_SESSION) {
      // 새로고침 후에도 이름 + 4자리 번호 로그인 유지
      pinRefresh().then(function () { setAuthUI(); });
      startPinPolling();
    } else {
      ADMIN.sessionBound = false;
      myChildren = [];
      resetJoinState();
      restoreDemoMode();
      setAuthUI();
      updateDirectorSwitchUI();
    }
  }
  function kakaoLogin() {
    if (!sb) { showToast('서버 설정을 불러오지 못했습니다'); return; }
    sb.auth.signInWithOAuth({ provider: 'kakao', options: { redirectTo: 'https://jskumdo.kr/app.html' } });
  }
  function logout() {
    if (PIN_SESSION) pinLogout(false);
    if (authSession && sb) sb.auth.signOut();
  }
  /* ----- 상단 로그인 버튼 · 로그인/계정 모달 ----- */
  function openLoginModal() {
    var m = $('#loginModal');
    if (!m) return;
    m.hidden = false;
    var logged = !!(authSession || PIN_SESSION);
    var g = $('#loginModalGuest'), u = $('#loginModalUser');
    if (g) g.hidden = logged;
    if (u) u.hidden = !logged;
    if (logged) {
      var nm = $('#authUserName'), sb2 = $('#authUserSub'), av = $('#authUserAvatar');
      if ($('#loginModalName') && nm) $('#loginModalName').textContent = nm.textContent;
      if ($('#loginModalSub') && sb2) $('#loginModalSub').textContent = sb2.textContent;
      if ($('#loginModalAvatar') && av) $('#loginModalAvatar').textContent = av.textContent;
    }
  }
  function closeLoginModal() { var m = $('#loginModal'); if (m) m.hidden = true; }
  function goPinLoginFromModal() {
    closeLoginModal();
    if (ui.tab !== 'home') switchTab('home');
    var card = $('#authCard');
    if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    var form = $('#pinForm'), tg = $('#pinToggleBtn');
    if (form && form.hidden && tg) tg.click();
    var inp = $('#pinName');
    if (inp) { try { inp.focus(); } catch (e) { /* noop */ } }
  }
  function bindLoginModal() {
    var hb = $('#headerAuthBtn');
    if (hb) hb.addEventListener('click', openLoginModal);
    var m = $('#loginModal');
    if (!m) return;
    var close = $('#loginModalClose');
    if (close) close.addEventListener('click', closeLoginModal);
    $all('[data-login-close]', m).forEach(function (el) { el.addEventListener('click', closeLoginModal); });
    var kakao = $('#modalKakaoBtn');
    if (kakao) kakao.addEventListener('click', function () { closeLoginModal(); kakaoLogin(); });
    var pinGo = $('#modalPinGoBtn');
    if (pinGo) pinGo.addEventListener('click', goPinLoginFromModal);
    var sw = $('#loginModalSwitchBtn');
    if (sw) sw.addEventListener('click', function () { logout(); closeLoginModal(); openLoginModal(); });
    var lo = $('#loginModalLogoutBtn');
    if (lo) lo.addEventListener('click', function () { closeLoginModal(); logout(); showToast('로그아웃했습니다'); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !m.hidden) closeLoginModal(); });
  }
  function loadMyChildren() {
    return sb.from('students').select('*').neq('status', 'left').order('created_at').then(function (res) {
      if (res.error) { setAuthUI(); return; }
      myChildren = (res.data || []).map(mapStudent);
      if (myChildren.length) enterRealMode();
      else { restoreDemoMode(); setAuthUI(); }
      if (authSession) loadMyJoinRequests();
    });
  }
  function setAuthUI() {
    var guest = $('#authGuest'), user = $('#authUser'), match = $('#matchForm');
    if (!guest || !user || !match) return;
    var logged = !!authSession || !!PIN_SESSION;
    guest.hidden = logged;
    user.hidden = !logged;
    match.hidden = !authSession || myChildren.length > 0;
    var pinBox = $('#pinLoginBox');
    if (pinBox) pinBox.hidden = logged;
    if (logged) {
      if (authSession) {
        var meta = (authSession.user && authSession.user.user_metadata) || {};
        var nick = meta.full_name || meta.name || meta.nickname || meta.preferred_username || (authSession.user.email ? String(authSession.user.email).split('@')[0] : '학부모');
        var adultsOnly = myChildren.length > 0 && myChildren.every(function (c) { return isAdultFields(c.clsName, c.grade); });
        if (ADMIN.sessionBound) {
          $('#authUserName').textContent = (ADMIN.name || DIRECTOR_NAME) + ' 관장님';
          $('#authUserAvatar').textContent = '진';
          $('#authUserSub').textContent = '관장님 계정 · 카카오 로그인';
        } else if (adultsOnly) {
          var ac = myChildren[0];
          $('#authUserName').textContent = ac.name + ' 관원님';
          $('#authUserAvatar').textContent = ac.initial;
          $('#authUserSub').textContent = '성인부 · ' + (ac.rank || '무급') + ' · 연결된 관원';
        } else {
          $('#authUserName').textContent = nick + ' 님';
          $('#authUserAvatar').textContent = initialOf(nick);
          $('#authUserSub').textContent = myChildren.length
            ? '연결된 자녀 · ' + myChildren.map(function (c) { return c.name; }).join(', ')
            : '관원을 처음 한 번만 연결해 주세요';
        }
      } else if (PIN_SESSION && PIN_SESSION.director) {
        $('#authUserName').textContent = DIRECTOR_NAME + ' 관장님';
        $('#authUserAvatar').textContent = '진';
        $('#authUserSub').textContent = '관장님 계정 · 간편 로그인';
      } else {
        var child = myChildren[0];
        var cname = child ? child.name : (PIN_SESSION.name || '관원');
        var adultLogin = child ? isAdultFields(child.clsName, child.grade) : false;
        $('#authUserName').textContent = adultLogin ? cname + ' 관원님' : cname + ' 어린이';
        $('#authUserAvatar').textContent = child ? child.initial : initialOf(cname);
        $('#authUserSub').textContent = adultLogin
          ? ('성인부 · ' + (child.rank || '무급') + ' · 간편 로그인')
          : '간편 로그인 · 이름 + 4자리 번호';
      }
    }
    if (!logged) {
      PUSH.syncedFor = '';
      // 로그아웃 후에도 이전 관원 이름이 숨김 DOM에 남지 않도록 초기화
      if ($('#authUserName')) $('#authUserName').textContent = '로그인됨';
      if ($('#authUserSub')) $('#authUserSub').textContent = '연결 완료';
      if ($('#authUserAvatar')) $('#authUserAvatar').textContent = '관';
      if ($('#loginModalName')) $('#loginModalName').textContent = '로그인됨';
      if ($('#loginModalSub')) $('#loginModalSub').textContent = '';
      if ($('#loginModalAvatar')) $('#loginModalAvatar').textContent = '관';
    }
    var hb = $('#headerAuthBtn');
    if (hb) {
      hb.textContent = logged ? '계정' : '로그인';
      hb.classList.toggle('is-user', logged);
      hb.setAttribute('aria-label', logged ? '내 계정 · 로그아웃' : '로그인');
    }
    var lmg = $('#loginModalGuest'), lmu = $('#loginModalUser');
    if (lmg && lmu) {
      lmg.hidden = logged;
      lmu.hidden = !logged;
      if (logged) {
        if ($('#loginModalName')) $('#loginModalName').textContent = $('#authUserName').textContent;
        if ($('#loginModalSub')) $('#loginModalSub').textContent = $('#authUserSub').textContent;
        if ($('#loginModalAvatar')) $('#loginModalAvatar').textContent = $('#authUserAvatar').textContent;
      }
    }
    pushSyncIfNeeded();
    renderPushCard();
    updateModeNote();
    renderJoinBox();
  }
  function updateModeNote() {
    var el = $('#homeModeNote');
    if (!el) return;
    if (realMode && PIN_SESSION && !authSession) {
      var adult = kidIsAdult(state.activeKid);
      el.innerHTML = '<i></i><span><b>간편 로그인</b>(이름 + 4자리 번호)으로 연결되었습니다 — 관장님이 ' + (adult ? '출석을' : '등원·하원을') + ' 처리하면 이 화면에 <b>바로</b> 반영됩니다.</span>';
    } else if (realMode) {
      el.innerHTML = '<i></i><span>실시간 서버와 연결되었습니다 — 관장님이 등원·하원을 처리하면 이 화면에 <b>바로</b> 반영됩니다.</span>';
    } else if (isDirectorGuest()) {
      el.innerHTML = '<i></i><span>관장님 계정으로 보고 있습니다 — 관원 화면은 관원·학부모가 로그인했을 때 표시됩니다.</span>';
    } else if (isLoggedIn()) {
      el.innerHTML = '<i></i><span>아직 연결된 관원이 없습니다 — 로그인 카드에서 관원을 연결하거나 신규 등록을 신청해 주세요.</span>';
    } else {
      el.innerHTML = '<i></i><span>로그인 전에는 도장의 공개 정보인 <b>일정안내</b>·<b>공지사항</b>만 보입니다. 로그인하면 관원의 기록이 여기에 연결됩니다.</span>';
    }
  }
  function handleMatchSubmit(e) {
    e.preventDefault();
    var msgEl = $('#matchMsg');
    var name = $('#matchName').value.trim();
    var phone = $('#matchPhone').value.trim();
    if (!name || !phone) { msgEl.textContent = '이름과 등록 연락처를 모두 입력해 주세요.'; msgEl.hidden = false; return; }
    msgEl.hidden = true;
    if (!sb) { msgEl.textContent = '서버에 연결할 수 없습니다.'; msgEl.hidden = false; return; }
    rpcCall('parent_match_student', { p_child_name: name, p_phone: phone }).then(function (data) {
      if (!data || !data.length) throw new Error('일치하는 관원을 찾지 못했습니다. 이름과 등록 연락처를 확인해 주세요.');
      showToast(name + ' 연결 완료!');
      $('#matchName').value = '';
      $('#matchPhone').value = '';
      return loadMyChildren();
    }).catch(function (err) {
      msgEl.textContent = (err && err.message) || '연결에 실패했습니다.';
      msgEl.hidden = false;
      // "일치하는 관원을 찾지 못했어요" → 바로 신규 관원 등록 신청 폼을 열어 미리 채워 준다
      if (String(msgEl.textContent).indexOf('찾지 못했') >= 0) {
        var latest = latestJoinRequest();
        if (!(latest && latest.status === 'pending')) {
          if ($('#joinName') && !$('#joinName').value) $('#joinName').value = name;
          if ($('#joinPhone') && !$('#joinPhone').value) $('#joinPhone').value = phone;
          openJoinForm();
        }
      }
    });
  }

  /* ----- 신규 관원 등록 신청 (카카오 로그인 후 연결된 관원이 없을 때) ----- */
  function latestJoinRequest() {
    return (JOIN.items && JOIN.items.length) ? JOIN.items[0] : null;
  }
  function resetJoinState() {
    stopJoinPoll();
    JOIN.loaded = false;
    JOIN.items = [];
    JOIN.open = false;
    renderJoinBox();
  }
  function stopJoinPoll() {
    if (joinPollTimer) clearInterval(joinPollTimer);
    joinPollTimer = null;
  }
  function startJoinPoll() {
    if (joinPollTimer) return;
    joinPollTimer = setInterval(function () {
      if (!authSession || document.hidden) return;
      var latest = latestJoinRequest();
      if (latest && latest.status === 'pending') loadMyJoinRequests();
      else stopJoinPoll();
    }, 10000);
  }
  function loadMyJoinRequests() {
    if (!sb || !authSession) { JOIN.items = []; renderJoinBox(); return Promise.resolve(); }
    var hadPending = JOIN.items.some(function (x) { return x.status === 'pending'; });
    return rpcCall('my_join_requests', {}).then(function (data) {
      if (!authSession) return;
      JOIN.loaded = true;
      JOIN.items = Array.isArray(data) ? data : [];
      renderJoinBox();
      var latest = latestJoinRequest();
      if (hadPending && latest && latest.status === 'approved') {
        showToast('🎉 관장님 승인이 완료되었어요! ' + latest.name + ' 관원이 연결되었습니다');
        return loadMyChildren().then(function () {
          if (ui.tab !== 'home') switchTab('home');
        });
      }
    }).catch(function () { /* 네트워크 오류는 다음 주기에 다시 시도 */ });
  }
  function openJoinForm() {
    var latest = latestJoinRequest();
    if (latest && latest.status === 'pending') return; // 대기 중에는 폼 대신 대기 카드
    JOIN.open = true;
    var box = $('#joinBox'); if (box) box.hidden = false;
    var form = $('#joinForm'); if (form) form.hidden = false;
    var btn = $('#joinOpenBtn'); if (btn) btn.setAttribute('aria-expanded', 'true');
    joinMsgShow('');
    try { if ($('#joinName')) $('#joinName').focus(); } catch (e) { /* noop */ }
  }
  function renderJoinBox() {
    var box = $('#joinBox');
    if (!box) return;
    var latest = latestJoinRequest();
    var pending = !!(latest && latest.status === 'pending');
    var visible = !!authSession && (myChildren.length === 0 || pending);
    box.hidden = !visible;
    if (!visible) { stopJoinPoll(); return; }
    var card = $('#joinStatusCard'), openBtn = $('#joinOpenBtn'), form = $('#joinForm');
    if (pending) {
      card.hidden = false;
      card.className = 'join-status-card';
      card.innerHTML =
        '<span class="jsc-badge">⏳ 관장님 승인 대기 중</span>' +
        '<strong class="jsc-name">' + esc(latest.name) + ' · ' + (latest.class_name === '성인부' ? '🥋 성인부' : '🧒 유초등부') + (latest.grade && latest.class_name !== '성인부' ? ' · ' + esc(latest.grade) : '') + '</strong>' +
        '<span class="jsc-sub">' + esc(phoneFmt(latest.phone)) + (latest.gender ? ' · ' + esc(latest.gender) : '') + (latest.class_time ? ' · ' + esc(latest.class_time) : '') + (latest.desired_pin ? ' · 희망 출결번호 ' + esc(latest.desired_pin) : '') + (latest.created_at ? ' · 신청 ' + esc(latest.created_at) : '') + '</span>' +
        '<p class="jsc-note">관장님이 확인하고 승인하면 이 화면이 <b>자동으로 관원 홈</b>으로 바뀝니다. 기다리는 동안 화면을 새로고침해도 그대로 유지돼요.</p>';
      openBtn.hidden = true;
      form.hidden = true;
      JOIN.open = false;
      openBtn.setAttribute('aria-expanded', 'false');
      startJoinPoll();
      return;
    }
    stopJoinPoll();
    openBtn.hidden = false;
    if (latest && latest.status === 'rejected') {
      card.hidden = false;
      card.className = 'join-status-card is-rejected';
      card.innerHTML =
        '<span class="jsc-badge">❌ 신청 반려됨</span>' +
        '<strong class="jsc-name">' + esc(latest.name) + ' · ' + (latest.class_name === '성인부' ? '🥋 성인부' : '🧒 유초등부') + '</strong>' +
        '<span class="jsc-sub">' + (latest.created_at ? esc(latest.created_at) + ' 신청 · ' : '') + '관장님 확인 결과 반려되었어요.</span>' +
        '<p class="jsc-note">내용을 고쳐 다시 신청하거나 도장으로 문의해 주세요 (062-447-0606).</p>';
    } else {
      card.hidden = true;
      card.innerHTML = '';
    }
    form.hidden = !JOIN.open;
    openBtn.setAttribute('aria-expanded', JOIN.open ? 'true' : 'false');
  }
  function joinClassValue() {
    var r = document.querySelector('#joinForm input[name="joinClass"]:checked');
    return r ? r.value : '유초등부';
  }
  function syncJoinClassUI() {
    var adult = joinClassValue() === '성인부';
    var nl = $('#joinNameLabel'); if (nl) nl.innerHTML = (adult ? '이름' : '아이 이름') + ' <em>필수</em>';
    var pl = $('#joinPhoneLabel'); if (pl) pl.innerHTML = (adult ? '본인 연락처' : '학부모 연락처') + ' <em>필수</em>';
    var gf = $('#joinGradeField'); if (gf) gf.hidden = adult;
    var tf = $('#joinTimeField'); if (tf) tf.hidden = !adult;
    var bf = $('#joinBeltField'); if (bf) bf.hidden = !adult;
    var ph = $('#joinPhone'); if (ph) ph.placeholder = '010-0000-0000';
  }
  function joinMsgShow(text) {
    var el = $('#joinMsg');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
  }
  function resetJoinForm() {
    var f = $('#joinForm');
    if (!f) return;
    try { f.reset(); } catch (e) { /* noop */ }
    syncJoinClassUI();
    joinMsgShow('');
  }
  function handleJoinSubmit(e) {
    e.preventDefault();
    if (!authSession) { joinMsgShow('카카오 로그인이 필요합니다.'); return; }
    var cls = joinClassValue();
    var adult = cls === '성인부';
    var name = (($('#joinName') && $('#joinName').value) || '').trim();
    var phone = (($('#joinPhone') && $('#joinPhone').value) || '').trim();
    var phoneD = phoneDigits(phone);
    var grade = adult ? null : (($('#joinGrade') && $('#joinGrade').value) || '').trim();
    var time = adult ? (($('#joinTime') && $('#joinTime').value) || '') : null;
    var belt = adult ? (($('#joinBelt') && $('#joinBelt').value) || '무급') : '무급';
    var pin = (($('#joinPin') && $('#joinPin').value) || '').replace(/\D/g, '');
    var memo = (($('#joinMemo') && $('#joinMemo').value) || '').trim();
    var jgEl = document.querySelector('#joinForm input[name="joinGender"]:checked');
    var gender = jgEl ? jgEl.value : '';
    if (!name) { joinMsgShow(adult ? '이름을 입력해 주세요.' : '아이 이름을 입력해 주세요.'); $('#joinName').focus(); return; }
    if (phoneD.length < 9 || phoneD.length > 11) { joinMsgShow(adult ? '본인 연락처를 정확히 입력해 주세요.' : '학부모 연락처를 정확히 입력해 주세요.'); $('#joinPhone').focus(); return; }
    if (!adult && !grade) { joinMsgShow('학교와 학년을 입력해 주세요 (예: 일동초 4학년).'); $('#joinGrade').focus(); return; }
    if (adult && !time) { joinMsgShow('수련 시간대를 골라 주세요.'); $('#joinTime').focus(); return; }
    if (pin && !/^\d{4}$/.test(pin)) { joinMsgShow('희망 출결번호는 숫자 4자리로 입력해 주세요.'); $('#joinPin').focus(); return; }
    joinMsgShow('');
    var btn = $('#joinSubmitBtn'); if (btn) btn.disabled = true;
    rpcCall('submit_join_request', {
      p_name: name, p_class_name: cls, p_phone: phone,
      p_grade: adult ? null : grade, p_belt: belt, p_class_time: adult ? time : null,
      p_desired_pin: pin || null, p_memo: memo || null, p_gender: gender || null
    }).then(function (row) {
      showToast(row && row.updated ? '📝 등록 신청 내용을 새로 저장했어요! 관장님 승인을 기다려 주세요' : '📝 등록 신청을 보냈어요! 관장님 승인을 기다려 주세요');
      JOIN.open = false;
      resetJoinForm();
      return loadMyJoinRequests();
    }).catch(function (err) {
      joinMsgShow((err && err.message) || '신청을 보내지 못했습니다.');
    }).then(function () { if (btn) btn.disabled = false; });
  }

  /* ----- 간편 로그인: 이름 + 4자리 번호 (카톡 없는 아이) ----- */
  function loadPinSession() {
    try {
      var raw = localStorage.getItem(PIN_KEY);
      if (!raw) return null;
      var s = JSON.parse(raw);
      if (s && s.name && s.pin && /^\d{4}$/.test(String(s.pin))) {
        return { name: String(s.name), pin: String(s.pin), studentId: s.studentId || null, director: !!s.director };
      }
    } catch (e) { /* noop */ }
    return null;
  }
  function savePinSession() {
    try {
      if (PIN_SESSION) localStorage.setItem(PIN_KEY, JSON.stringify(PIN_SESSION));
      else localStorage.removeItem(PIN_KEY);
    } catch (e) { /* noop */ }
  }
  function pinMsgShow(text) {
    var el = $('#pinMsg');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
  }
  function handlePinSubmit(e) {
    e.preventDefault();
    var name = (($('#pinName') && $('#pinName').value) || '').trim();
    var pin = (($('#pinCode') && $('#pinCode').value) || '').replace(/\D/g, '');
    if (!name) { pinMsgShow('관원 이름을 입력해 주세요.'); $('#pinName').focus(); return; }
    if (!/^\d{4}$/.test(pin)) { pinMsgShow('4자리 숫자 번호를 입력해 주세요.'); $('#pinCode').focus(); return; }
    pinMsgShow('');
    if (!sb) { pinMsgShow('서버에 연결할 수 없습니다.'); return; }
    var btn = $('#pinForm button[type="submit"]');
    if (btn) btn.disabled = true;
    var isDirectorName = name.replace(/\s|관장님/g, '') === DIRECTOR_NAME;
    var loginCall = isDirectorName
      ? rpcCall('director_pin_login', { p_name: name, p_pin: pin }).then(function (r) {
          if (!r || !r.ok) throw new Error('이진성 관장님 PIN이 올바르지 않습니다.');
          return r;
        })
      : rpcCall('student_pin_login', { p_name: name, p_pin: pin });
    loginCall.then(function (data) {
      if (isDirectorName) {
        PIN_SESSION = { name: DIRECTOR_NAME, pin: pin, director: true, studentId: null };
        savePinSession();
        if ($('#pinCode')) $('#pinCode').value = '';
        pinMsgShow('');
        applyDirectorPinSession();
        showToast('🥋 ' + DIRECTOR_NAME + ' 관장님 — 관장님 대시보드로 들어갑니다');
        return;
      }
      if (!data || !data.student) throw new Error('이름 또는 4자리 번호가 올바르지 않습니다.');
      PIN_SESSION = { name: name, pin: pin, studentId: data.student.id };
      savePinSession();
      applyPinData(data);
      startPinPolling();
      if ($('#pinCode')) $('#pinCode').value = '';
      pinMsgShow('');
      var stAdult = isAdultFields(data.student.class_name, data.student.grade);
      showToast(data.student.name + (stAdult ? ' 관원님 간편 로그인! 오늘 출석과 승단 일정을 확인하세요' : ' 간편 로그인! 오늘의 등·하원을 확인하세요'));
    }).catch(function (err) {
      pinMsgShow((err && err.message) || '로그인에 실패했습니다.');
    }).then(function () { if (btn) btn.disabled = false; });
  }
  function applyPinData(data) {
    myChildren = [mapStudent(data.student)];
    applyRealChildren();
    applyAttendanceRows(data.attendance || []);
    setAuthUI();
    if (ui.tab === 'mission') renderMission();
    if (ui.tab === 'album') renderAlbum();
    if (ui.tab === 'schedule') renderSchedule();
    if (ui.tab === 'notice') renderNotices();
    loadMyApplications();
  }
  function pinRefresh() {
    if (!sb || !PIN_SESSION) return Promise.resolve(false);
    var ps = PIN_SESSION;
    if (ps.director) {
      // '이진성 + 관장님 PIN' 간편 로그인 — 서버에 PIN을 다시 확인한다
      return rpcCall('director_pin_login', { p_name: DIRECTOR_NAME, p_pin: ps.pin }).then(function (r) {
        if (!PIN_SESSION || PIN_SESSION.pin !== ps.pin) return false;
        if (!r || !r.ok) {
          pinLogout(true);
          showToast('관장님 간편 로그인이 해제되었습니다');
          return false;
        }
        return true;
      }).catch(function () { return false; });
    }
    return rpcCall('student_pin_login', { p_name: ps.name, p_pin: ps.pin }).then(function (data) {
      if (!PIN_SESSION || PIN_SESSION.pin !== ps.pin) return false;
      if (!data || !data.student) {
        pinLogout(true);
        showToast('간편 로그인이 해제되었습니다. 관장님께 문의해 주세요');
        return false;
      }
      applyPinData(data);
      return true;
    }).catch(function () { return false; /* 네트워크 오류는 다음 주기에 다시 시도 */ });
  }
  function startPinPolling() {
    if (pinPollTimer) clearInterval(pinPollTimer);
    pinPollTimer = setInterval(function () {
      if (!PIN_SESSION || authSession || document.hidden) return;
      pinRefresh();
    }, PIN_POLL_MS);
  }
  function stopPinPolling() {
    if (pinPollTimer) clearInterval(pinPollTimer);
    pinPollTimer = null;
  }
  function restoreDemoMode() {
    // 로그아웃 · 관원 미연결 → 로그인 전 상태(관원 데이터 없음)로 되돌린다
    KID_ORDER = [];
    KIDS = {};
    state = clone(DEFAULT_STATE);
    realMode = false;
    myChildren = [];
    dbAttendance = {};
    myApplications = {};
    shuttleStatus = {};
    shuttleOutStatus = {};
    SHUTTLE_LIVE.data = null;
    // 앨범 모달 등에 이전 관원 이름이 남지 않도록
    var mm = $('#modalMeta'); if (mm) mm.innerHTML = '';
    var mt = $('#modalTitle'); if (mt) mt.textContent = '';
    var mc = $('#modalComment'); if (mc) mc.textContent = '';
    refreshAll();
    if (ui.tab === 'mission') renderMission();
    if (ui.tab === 'album') renderAlbum();
  }
  function pinLogout(silent) {
    stopPinPolling();
    var wasDirectorPin = !!(PIN_SESSION && PIN_SESSION.director);
    PIN_SESSION = null;
    try { localStorage.removeItem(PIN_KEY); } catch (e) { /* noop */ }
    if (wasDirectorPin && ADMIN.unlocked && ADMIN.role === 'director' && ADMIN.pin !== DIRECTOR_SESSION_PIN) lockAdmin();
    if (!authSession) restoreDemoMode();
    setAuthUI();
    if (!silent) showToast('로그아웃했습니다');
  }

  /* =============== 등·하원 폰 알림 (PWA Web Push · Service Worker) =============== */
  var PUSH = { reg: null, sub: null, busy: false, syncedFor: '' };
  var PUSH_SW_URL = '/sw.js';

  function pushVapidKey() {
    return ((window.JINSEONG_SUPABASE || {}).vapidPublicKey) || '';
  }
  function pushSupported() {
    return ('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window);
  }
  function pushIsIOS() {
    var ua = navigator.userAgent || '';
    return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function pushIsStandalone() {
    if (navigator.standalone === true) return true;
    return !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  }
  function pushLoggedIn() { return !!(authSession || PIN_SESSION) && myChildren.length > 0; }
  function pushIsOn() {
    return !!(PUSH.sub && pushSupported() && Notification.permission === 'granted');
  }
  function pushB64UrlToBytes(base64String) {
    var n = base64String.length % 4;
    var padded = base64String + '===='.slice(0, (4 - n) % 4);
    var b64 = padded.replace(/-/g, '+').replace(/_/g, '/');
    var raw = atob(b64);
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function pushBytesToB64Url(buf) {
    if (!buf) return '';
    var bytes = new Uint8Array(buf);
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function pushEnsureSw() {
    if (PUSH.reg && PUSH.reg.active) return Promise.resolve(PUSH.reg);
    if (!('serviceWorker' in navigator)) return Promise.reject(new Error('이 브라우저는 앱 알림을 지원하지 않아요'));
    return navigator.serviceWorker.register(PUSH_SW_URL).then(function (reg) {
      PUSH.reg = reg;
      return navigator.serviceWorker.ready;
    });
  }
  function pushRefreshState() {
    if (!pushSupported()) { PUSH.sub = null; renderPushCard(); return; }
    pushEnsureSw().then(function (reg) {
      return reg.pushManager.getSubscription();
    }).then(function (sub) {
      PUSH.sub = sub || null;
      renderPushCard();
    }).catch(function () { PUSH.sub = null; renderPushCard(); });
  }
  function pushSubKeys(sub) {
    return {
      p256dh: sub.getKey ? pushBytesToB64Url(sub.getKey('p256dh')) : '',
      auth: sub.getKey ? pushBytesToB64Url(sub.getKey('auth')) : ''
    };
  }
  function pushSaveForChildren(sub) {
    if (!myChildren.length) return Promise.reject(new Error('로그인 정보가 없어요'));
    var keys = pushSubKeys(sub);
    var pinMode = !authSession && !!PIN_SESSION;
    return Promise.all(myChildren.map(function (c) {
      return rpcCall('save_push_subscription', {
        p_student_id: c.id,
        p_endpoint: sub.endpoint,
        p_p256dh: keys.p256dh,
        p_auth: keys.auth,
        p_user_agent: String(navigator.userAgent || '').slice(0, 300),
        p_pin_name: pinMode ? PIN_SESSION.name : null,
        p_pin: pinMode ? PIN_SESSION.pin : null
      });
    })).then(function () { return true; });
  }
  function pushSyncIfNeeded() {
    if (!PUSH.sub || !pushLoggedIn() || !pushSupported() || Notification.permission !== 'granted') return;
    var key = myChildren.map(function (c) { return c.id; }).join(',');
    if (PUSH.syncedFor === key) return;
    PUSH.syncedFor = key;
    pushSaveForChildren(PUSH.sub).catch(function () { PUSH.syncedFor = ''; });
  }
  function pushLabels() {
    if (kidIsAdult(state.activeKid)) {
      return {
        title: '도장 일정 · 출석 알림',
        desc: '출석 처리와 승단·강습회 일정이 있으면 이 폰으로 알려드려요.',
        onTitle: '도장 일정 · 출석 알림 켜짐',
        onDesc: '출석 처리와 주요 일정이 있으면 이 폰으로 알려드려요.',
        offDesc: '로그인하면 출석과 도장 일정을 이 폰으로 알려드려요.',
        iosDesc: '아이폰은 홈 화면에 추가한 앱에서 알림을 켤 수 있어요.'
      };
    }
    return {
      title: '등·하원 폰 알림',
      desc: '등원·하원이 처리되면 이 폰으로 바로 알려드려요.',
      onTitle: '등·하원 폰 알림 켜짐',
      onDesc: '등원·하원이 처리되면 이 폰으로 바로 알려드려요.',
      offDesc: '로그인하면 등원·하원 때 이 폰으로 바로 알려드려요.',
      iosDesc: '아이폰은 홈 화면에 추가한 앱에서 알림을 켤 수 있어요.'
    };
  }
  function renderPushCard() {
    var card = $('#pushCard');
    if (!card) return;
    var title = $('#pushTitle'), desc = $('#pushDesc'), btn = $('#pushToggleBtn'), hint = $('#pushHint');
    if (!title || !desc || !btn || !hint) return;
    pushSyncIfNeeded();
    var on = pushIsOn();
    var L = pushLabels();
    hint.hidden = true; hint.innerHTML = '';
    btn.disabled = false;
    btn.classList.toggle('on', on);
    card.classList.toggle('on', on);

    if (!pushSupported()) {
      title.textContent = L.title;
      desc.textContent = '이 브라우저는 웹 알림을 지원하지 않아요.';
      btn.textContent = '지원 안 함';
      btn.disabled = true;
      return;
    }
    if (pushIsIOS() && !pushIsStandalone()) {
      card.classList.remove('on');
      btn.classList.remove('on');
      title.textContent = L.title + ' (아이폰)';
      desc.textContent = L.iosDesc;
      btn.textContent = '켜는 방법';
      hint.hidden = false;
      hint.innerHTML = '사파리 아래 <b>공유</b> 버튼 → <b>홈 화면에 추가</b> → 홈 화면의 <b>진성검도관</b> 앱을 열고 <b>알림 켜기</b>를 눌러 주세요.';
      return;
    }
    if (on) {
      title.textContent = L.onTitle;
      desc.textContent = L.onDesc;
      btn.textContent = '알림 끄기';
      return;
    }
    if (!pushLoggedIn()) {
      title.textContent = L.title;
      desc.textContent = L.offDesc;
      btn.textContent = '알림 켜기';
      return;
    }
    if (Notification.permission === 'denied') {
      title.textContent = L.title;
      desc.textContent = '브라우저에서 알림 권한이 꺼져 있어요.';
      btn.textContent = '알림 켜기';
      btn.disabled = true;
      hint.hidden = false;
      hint.innerHTML = '주소창 옆 <b>자물쇠(사이트 설정)</b>에서 <b>알림</b>을 <b>허용</b>으로 바꾼 뒤 다시 열어 주세요.';
      return;
    }
    title.textContent = L.title;
    desc.textContent = L.desc;
    btn.textContent = '알림 켜기';
  }
  function pushEnable() {
    if (PUSH.busy) return;
    if (!pushSupported()) { showToast('이 브라우저는 앱 알림을 지원하지 않아요'); return; }
    if (pushIsIOS() && !pushIsStandalone()) {
      renderPushCard();
      showToast('공유 → 홈 화면에 추가 후 앱에서 알림을 켜 주세요');
      return;
    }
    if (!pushLoggedIn()) { showToast('먼저 카카오 로그인 또는 간편 로그인을 해 주세요'); return; }
    if (!pushVapidKey()) { showToast('알림 설정을 불러오지 못했어요'); return; }
    PUSH.busy = true;
    var btn = $('#pushToggleBtn'); if (btn) btn.disabled = true;
    Notification.requestPermission().then(function (perm) {
      if (perm !== 'granted') {
        renderPushCard();
        showToast(perm === 'denied' ? '브라우저 알림 권한이 거부됐어요. 사이트 설정에서 허용으로 바꿔 주세요' : '알림을 받으려면 권한을 허용해 주세요');
        return null;
      }
      return pushEnsureSw().then(function (reg) {
        return reg.pushManager.getSubscription().then(function (existing) {
          if (existing) return existing;
          return reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: pushB64UrlToBytes(pushVapidKey())
          });
        });
      }).then(function (sub) {
        PUSH.sub = sub;
        return pushSaveForChildren(sub).then(function () {
          PUSH.syncedFor = myChildren.map(function (c) { return c.id; }).join(',');
          return true;
        });
      });
    }).then(function (saved) {
      if (saved) showToast(pushLabels().title + '을 켰어요');
    }).catch(function (e) {
      showToast('알림을 켜지 못했어요: ' + ((e && e.message) || '브라우저 오류'));
    }).then(function () {
      PUSH.busy = false;
      renderPushCard();
    });
  }
  function pushDisable() {
    if (PUSH.busy) return;
    PUSH.busy = true;
    var sub = PUSH.sub;
    var endpoint = sub ? sub.endpoint : '';
    var pinMode = !authSession && !!PIN_SESSION;
    var reqs = (myChildren || []).map(function (c) {
      return rpcCall('delete_push_subscription', {
        p_student_id: c.id, p_endpoint: endpoint,
        p_pin_name: pinMode ? PIN_SESSION.name : null,
        p_pin: pinMode ? PIN_SESSION.pin : null
      }).catch(function () { return null; });
    });
    Promise.all(reqs).then(function () {
      if (sub && sub.unsubscribe) return sub.unsubscribe();
    }).catch(function () {}).then(function () {
      PUSH.sub = null;
      PUSH.syncedFor = '';
      PUSH.busy = false;
      renderPushCard();
      showToast(pushLabels().title + '을 껐어요');
    });
  }
  function pushToggle() {
    if (pushIsOn()) pushDisable(); else pushEnable();
  }

  /* ----- 실서버 자녀 데이터 → 화면 상태 ----- */
  function applyRealChildren() {
    var prevActive = state.activeKid;
    KID_ORDER = myChildren.map(function (c) { return c.id; });
    var newKids = {};
    myChildren.forEach(function (c) {
      newKids[c.id] = { id: c.id, name: c.name, grade: c.grade, clsName: c.clsName, initial: c.initial, absences: [], classTime: c.classTime,
        danAcquiredAt: c.dan_acquired_at || '', workshopCount: Number(c.workshop_count || 0), workshopNotes: c.workshop_notes || '',
        shuttleUse: !!c.shuttle_use, shuttleRoute: c.shuttle_route || '', shuttleStop: c.shuttle_stop || '', shuttleTime: c.shuttle_time || '',
        shuttleDays: normalizeShuttleDays(c.shuttleDays), shuttleLat: c.shuttleLat, shuttleLng: c.shuttleLng };
    });
    KIDS = newKids;

    var base = clone(DEFAULT_STATE);
    base.customAlbum = [];
    base.stickerLog = {}; base.levelLog = {}; base.ranks = {}; base.stickers = {}; base.lifetime = {}; base.level = {}; base.stars = {}; base.gear = {}; base.gearNews = {}; base.attendance = {};
    myChildren.forEach(function (c) {
      base.ranks[c.id] = c.rank;
      base.stickers[c.id] = c.mission_points;
      base.lifetime[c.id] = c.lifetime_points;
      base.level[c.id] = c.level;
      base.stars[c.id] = c.stars;
      base.stickerLog[c.id] = c.stickerLog;
      base.levelLog[c.id] = c.levelLog;
      base.gear[c.id] = { unlocked: c.unlocked.slice(), equipped: Object.assign(defaultEquipped(), c.equipped) };
      base.gearNews[c.id] = false;
      base.attendance[c.id] = { status: 'none', inTime: null, outTime: null };
    });
    base.activeKid = newKids[prevActive] ? prevActive : KID_ORDER[0];
    base.albumSeen = true;
    state = base;
    realMode = true;
    loadShuttleStatus();
  }
  function applyStudentRow(row) {
    var id = row && row.id;
    if (!id || !state.gear[id]) return;
    state.ranks[id] = row.rank || '무급';
    state.stickers[id] = row.mission_points || 0;
    state.lifetime[id] = row.lifetime_points || 0;
    state.level[id] = row.level || 1;
    state.stars[id] = row.stars || 0;
    state.gear[id] = { unlocked: (row.unlocked_gear || ['top']).slice(), equipped: Object.assign(defaultEquipped(), row.equipped_gear || {}) };
    state.stickerLog[id] = row.sticker_log || [];
    state.levelLog[id] = row.level_log || [];
  }
  function enterRealMode() {
    applyRealChildren();
    setAuthUI();
    refreshAll();
    if (ui.tab === 'mission') renderMission();
    if (ui.tab === 'album') renderAlbum();
    loadAttendanceLogs();
    loadMyApplications();
    subscribeRealtime();
  }
  function applyAttendanceRows(rows) {
    var ids = KID_ORDER.slice();
    var next = {};
    ids.forEach(function (id) { next[id] = {}; });
    (rows || []).forEach(function (r) {
      var rec = next[r.student_id];
      if (!rec) return;
      rec[r.date] = { status: r.status, inTime: kstHM(r.check_in_at), outTime: kstHM(r.check_out_at) };
    });
    dbAttendance = next;
    var today = kstTodayIso();
    ids.forEach(function (id) {
      var lg = next[id][today];
      if (!lg || lg.status === 'absent') state.attendance[id] = { status: 'none', inTime: null, outTime: null };
      else state.attendance[id] = { status: lg.outTime ? 'out' : (lg.inTime ? 'in' : 'none'), inTime: lg.inTime, outTime: lg.outTime };
    });
    refreshAll();
  }
  function loadAttendanceLogs() {
    if (!sb || !realMode) return;
    if (PIN_SESSION && !authSession) return; // 간편 로그인은 RPC로 받아 온 출석 기록 사용
    var ids = KID_ORDER.slice();
    if (!ids.length) return;
    sb.from('attendance_logs').select('*').in('student_id', ids).order('date', { ascending: true }).then(function (res) {
      if (res.error || !res.data) return;
      applyAttendanceRows(res.data);
    });
  }
  function reloadMyData() {
    if (!sb || !realMode || !myChildren.length) return Promise.resolve();
    if (PIN_SESSION && !authSession) return pinRefresh();
    var ids = myChildren.map(function (c) { return c.id; });
    return sb.from('students').select('*').in('id', ids).then(function (res) {
      if (res.error || !res.data) return;
      myChildren = res.data.map(mapStudent);
      applyRealChildren();
      setAuthUI();
      refreshAll();
      loadMyApplications();
      return loadAttendanceLogs();
    });
  }
  function subscribeRealtime() {
    if (!sb || realtimeChannel) return;
    if (PIN_SESSION && !authSession) return; // 익명 간편 로그인은 주기 조회(pinRefresh)로 갱신
    realtimeChannel = sb.channel('jinseong-kendo-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance_logs' }, function () { if (realMode) loadAttendanceLogs(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'students' }, function () { if (realMode) reloadMyData(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'album_items' }, function () { loadAlbumFromDB(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notices_schedules' }, function () { loadNoticesFromDB(); })
      .subscribe();
  }

  /* =============== 토스트 =============== */
  var toastTimer = null;
  function showToast(msg) {
    var t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2400);
  }

  /* =============== 초기화 / 이벤트 바인딩 =============== */
  function bind() {
    // 탭
    $all('.tab').forEach(function (t) {
      t.addEventListener('click', function () { switchTab(t.getAttribute('data-tab')); });
    });

    // 홈 배너 → 공지 (하단 탭에서 빼고 서브뷰로 열림)
    $('#homeNoticeBanner').addEventListener('click', function () {
      openTopNotice();
    });
    $('#goScheduleBtn').addEventListener('click', function () { switchTab('schedule'); });
    $('#goNoticeBtn').addEventListener('click', function () { switchTab('notice'); });
    $('#noticeBack').addEventListener('click', function () { switchTab(ui.noticeFrom || 'home'); });
    $('#bellBtn').addEventListener('click', function () {
      openTopNotice();
      if (NOTICES[0]) showToast('도장 공지 · ' + NOTICES[0].title);
    });
    var pushToggleBtn = $('#pushToggleBtn');
    if (pushToggleBtn) pushToggleBtn.addEventListener('click', pushToggle);

    // 학부모 로그인 (카카오 OAuth) · 자녀 1회 연결
    var kakaoBtn = $('#kakaoLoginBtn');
    if (kakaoBtn) kakaoBtn.addEventListener('click', kakaoLogin);
    var logoutBtn = $('#logoutBtn');
    if (logoutBtn) logoutBtn.addEventListener('click', logout);
    var matchForm = $('#matchForm');
    if (matchForm) matchForm.addEventListener('submit', handleMatchSubmit);

    // 신규 관원 등록 신청 (카카오 로그인 후 연결된 관원이 없을 때)
    var joinOpenBtn = $('#joinOpenBtn');
    if (joinOpenBtn) joinOpenBtn.addEventListener('click', function () {
      if (JOIN.open) { JOIN.open = false; renderJoinBox(); return; }
      var latest = latestJoinRequest();
      if (latest && latest.status === 'rejected') {
        if ($('#joinName')) $('#joinName').value = latest.name || '';
        if ($('#joinPhone')) $('#joinPhone').value = phoneFmt(latest.phone || '');
        if ($('#joinGrade') && latest.grade && latest.class_name !== '성인부') $('#joinGrade').value = latest.grade;
        if ($('#joinMemo') && latest.memo) $('#joinMemo').value = latest.memo;
        var rad = document.querySelector('#joinForm input[name="joinClass"][value="' + latest.class_name + '"]');
        if (rad) rad.checked = true;
        syncJoinClassUI();
        if (latest.class_time && $('#joinTime')) $('#joinTime').value = latest.class_time;
        if (latest.belt && $('#joinBelt')) $('#joinBelt').value = latest.belt;
        if (latest.desired_pin && $('#joinPin')) $('#joinPin').value = latest.desired_pin;
        var jgRad = document.querySelector('#joinForm input[name="joinGender"][value="' + (latest.gender || '') + '"]');
        if (jgRad) jgRad.checked = true;
      }
      openJoinForm();
    });
    $all('#joinForm input[name="joinClass"]').forEach(function (r) {
      r.addEventListener('change', syncJoinClassUI);
    });
    var joinFormEl = $('#joinForm');
    if (joinFormEl) joinFormEl.addEventListener('submit', handleJoinSubmit);
    syncJoinClassUI();

    // 간편 로그인 (카톡 없는 아이 · 이름 + 4자리 번호)
    var pinToggle = $('#pinToggleBtn');
    if (pinToggle) pinToggle.addEventListener('click', function () {
      var form = $('#pinForm');
      if (!form) return;
      form.hidden = !form.hidden;
      pinToggle.setAttribute('aria-expanded', form.hidden ? 'false' : 'true');
      if (!form.hidden) pinMsgShow('');
      if (!form.hidden && $('#pinName')) { (($('#pinName').value) ? $('#pinCode') : $('#pinName')).focus(); }
    });
    var pinFormEl = $('#pinForm');
    if (pinFormEl) pinFormEl.addEventListener('submit', handlePinSubmit);
    var addKidForm = $('#addKidForm');
    if (addKidForm) addKidForm.addEventListener('submit', handleAddKidSubmit);
    bindLoginModal();
    bindAdminSubtabs();
    showAdminSec(ui.adminSec || 'dash');
    bindAdminFilters();
    var directorReturn = $('#directorReturnBtn');
    if (directorReturn) directorReturn.addEventListener('click', function () {
      ui.adminSec = 'dash';
      switchTab('admin');
    });
    var akClassSel = $('#akClass');
    if (akClassSel) akClassSel.addEventListener('change', syncAddKidClassUI);
    var akRouteSel = $('#akShuttleRoute');
    if (akRouteSel) akRouteSel.addEventListener('change', syncAkRouteUI);
    var akGeoBtn = $('#akShuttleGeoBtn');
    if (akGeoBtn) akGeoBtn.addEventListener('click', akGeoLookup);
    var akStopInp = $('#akShuttleStop');
    if (akStopInp) akStopInp.addEventListener('input', function () {
      var q = akRouteValue() + '|' + String(akStopInp.value || '').trim();
      if (ADDKID_GEO.query && ADDKID_GEO.query !== q) setGeoMsg($('#akShuttleGeoMsg'), '', false);
    });
    syncAkRouteUI();
    var addNoticeForm = $('#addNoticeForm');
    if (addNoticeForm) addNoticeForm.addEventListener('submit', handleAddNoticeSubmit);
    var addSchedForm = $('#addSchedForm');
    if (addSchedForm) addSchedForm.addEventListener('submit', handleAddSchedSubmit);
    var asType = $('#asType');
    if (asType) asType.addEventListener('change', syncAddSchedTypeUI);
    var asDate = $('#asDate');
    if (asDate) { asDate.addEventListener('change', syncAddSchedDates); asDate.addEventListener('input', syncAddSchedDates); }
    var asEndDate = $('#asEndDate');
    if (asEndDate) asEndDate.addEventListener('change', syncAddSchedDates);
    var asAllowApply = $('#asAllowApply');
    if (asAllowApply) asAllowApply.addEventListener('change', syncAddSchedTypeUI);
    var adultPushForm = $('#adultPushForm');
    if (adultPushForm) adultPushForm.addEventListener('submit', handleAdultPushSubmit);

    // 일정 카드 참가 신청 · 취소 (이벤트 위임)
    var schedViewEl = $('#view-schedule');
    if (schedViewEl) schedViewEl.addEventListener('click', function (e) {
      var t = e.target;
      while (t && t !== schedViewEl && !(t.getAttribute && (t.hasAttribute('data-apply-go') || t.hasAttribute('data-apply-cancel')))) t = t.parentNode;
      if (!t || t === schedViewEl || !t.getAttribute) return;
      if (t.hasAttribute('data-apply-go')) applyToSchedule(t.getAttribute('data-apply-go'), t.getAttribute('data-apply-kid'), t);
      else if (t.hasAttribute('data-apply-cancel')) cancelScheduleApplication(t.getAttribute('data-apply-cancel'), t.getAttribute('data-apply-kid'));
    });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && PIN_SESSION && !authSession) pinRefresh();
      if (!document.hidden && authSession && JOIN.loaded) loadMyJoinRequests();
    });

    // 관장님 모드 PIN 잠금
    var pinForm = $('#adminPinForm');
    if (pinForm) pinForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var pin = ($('#adminPinInput').value || '').trim();
      if (!pin) return;
      unlockAdmin(pin);
    });
    var lockBtn = $('#adminLockBtn');
    if (lockBtn) lockBtn.addEventListener('click', function () {
      var wasShuttle = ADMIN.role === 'shuttle';
      lockAdmin();
      showToast(wasShuttle ? '차량실장님 모드를 로그아웃했습니다' : '관장님 모드를 잠갔습니다');
    });
    var roleLogoutBtn = $('#adminRoleLogoutBtn');
    if (roleLogoutBtn) roleLogoutBtn.addEventListener('click', function () {
      lockAdmin();
      showToast('차량실장님 모드를 로그아웃했습니다');
    });
    var shuttlePinForm = $('#shuttlePinForm');
    if (shuttlePinForm) shuttlePinForm.addEventListener('submit', function (e) {
      e.preventDefault();
      saveShuttlePin();
    });

    // 일정 토글
    $all('.seg-toggle button').forEach(function (b) {
      b.addEventListener('click', function () {
        ui.schedView = b.getAttribute('data-view');
        renderSchedule();
      });
    });
    $('#schedPrev').addEventListener('click', function () {
      var ms = eventMonths(), i = ms.indexOf(ui.schedMonth);
      if (i > 0) { ui.schedMonth = ms[i - 1]; ui.schedSelected = null; renderSchedule(); }
    });
    $('#schedNext').addEventListener('click', function () {
      var ms = eventMonths(), i = ms.indexOf(ui.schedMonth);
      if (i < ms.length - 1) { ui.schedMonth = ms[i + 1]; ui.schedSelected = null; renderSchedule(); }
    });

    // 앨범 날짜 필터
    $('#albumDateFilter').addEventListener('change', function (e) {
      ui.albumDate = e.target.value;
      renderAlbum();
    });

    // 앨범 모달 닫기
    $('#modalClose').addEventListener('click', closeAlbumModal);
    $('#albumModal').addEventListener('click', function (e) {
      if (e.target.getAttribute('data-close') === '1') closeAlbumModal();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('#albumModal').hidden) closeAlbumModal();
    });

    // 성인부 유단자 승단 조건 카드 · 단증일 모달
    var danCardEl = $('#adultDanCard');
    if (danCardEl) danCardEl.addEventListener('click', function (e) {
      var t = e.target;
      while (t && t !== danCardEl && !(t.getAttribute && t.hasAttribute('data-dan-edit'))) t = t.parentNode;
      if (t && t !== danCardEl && t.getAttribute && t.hasAttribute('data-dan-edit')) openDanModal();
    });
    var danModalEl = $('#danModal');
    if (danModalEl) {
      danModalEl.addEventListener('click', function (e) {
        if (e.target.getAttribute && e.target.getAttribute('data-dan-close') === '1') closeDanModal();
      });
    }
    var danModalCloseBtn = $('#danModalClose');
    if (danModalCloseBtn) danModalCloseBtn.addEventListener('click', closeDanModal);
    var danFormEl = $('#danForm');
    if (danFormEl) danFormEl.addEventListener('submit', handleDanFormSubmit);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && danModalEl && !danModalEl.hidden) closeDanModal();
    });

    // 관장님 모드
    $('#resetAttendanceBtn').addEventListener('click', function () {
      state.attendance = clone(DEFAULT_STATE.attendance);
      saveState();
      refreshAll();
      showToast('오늘 상태를 예시 상태로 되돌렸습니다');
    });
    $('#upFile').addEventListener('change', function (e) {
      uploadFiles = Array.prototype.slice.call(e.target.files || []);
      renderUploadChips();
    });
    $('#uploadForm').addEventListener('submit', handleUploadSubmit);

    window.addEventListener('hashchange', function () {
      var h = (location.hash || '').replace('#', '');
      switchTab(h || 'home');
    });
  }

  function init() {
    PIN_SESSION = loadPinSession();
    KID_ORDER.forEach(function (id) { syncUnlocks(id); });
    bind();
    syncAddKidClassUI();
    syncAddSchedTypeUI();
    syncAddSchedDates();
    renderKidSwitch();
    renderHome();
    renderUploadKidOptions();
    renderMission();
    updateMissionDot();
    // 해시로 진입 (app.html#schedule 등)
    var h = (location.hash || '').replace('#', '');
    switchTab(['home', 'schedule', 'mission', 'album', 'notice', 'admin'].indexOf(h) >= 0 ? h : 'home');
    if (!state.albumSeen) $('#albumTabDot').classList.remove('off');
    // 실서버(Supabase): 공개 데이터 먼저 불러오고, 로그인 세션 복원
    setAuthUI();
    if (pushSupported()) pushRefreshState(); else renderPushCard();
    loadNoticesFromDB();
    loadAlbumFromDB();
    authInit();
    // 초등부 차량: 학부모 화면 실시간 위치 10초 재조회 · 관장님 화면 차량 명단 10초 재조회
    startShuttleLivePolling();
    setInterval(function () {
      if (sb && ADMIN.unlocked && ADMIN.pin && ui.tab === 'admin' && !document.hidden) loadInstructorShuttle();
      if (sb && ADMIN.unlocked && ADMIN.pin && ui.tab === 'admin' && (ui.adminSec === 'attend' || ui.adminSec === 'roster' || ui.adminSec === 'dash') && !document.hidden) loadJoinRequests();
      if (sb && ADMIN.unlocked && ADMIN.pin && ui.tab === 'admin' && ui.adminSec === 'dash' && !document.hidden) loadInquiries();
    }, 10000);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && ADMIN_SHUTTLE.tracking && !ADMIN_SHUTTLE.wakeLock) requestShuttleWakeLock();
    });
  }

  init();
})();
