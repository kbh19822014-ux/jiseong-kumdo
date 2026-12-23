/* =========================================================
   진성검도관 셀프 출결 태블릿 (kiosk.html)
   - 관장님 PIN(0606)은 instructor_roster 로 검증 후 localStorage 에 유지
   - 0~9 숫자 키패드로 4자리 출결번호(student_pin) 입력 → 등원/하원 자동 처리
   - 처리 : instructor_checkin RPC + send-push Edge Function (학부모/아이 폰 웹 푸시)
   - 이름 검색 · 부별 빠른 선택 보조
   ========================================================= */
(function () {
  'use strict';

  var CFG = window.JINSEONG_SUPABASE || {};
  var sb = (window.supabase && window.supabase.createClient && CFG.url && CFG.anonKey)
    ? window.supabase.createClient(CFG.url, CFG.anonKey)
    : null;

  var SESSION_KEY = 'jinseong-kiosk-session-v1';   // { pin } — 관장님 PIN 유지
  var WEEK = ['일', '월', '화', '수', '목', '금', '토'];

  var K = {
    pin: '',
    roster: [],          // instructor_roster 행 (오늘 출결 상태 포함)
    classKey: 'all',
    query: '',
    pinFilter: null,     // 같은 4자리 번호가 여러 명일 때 후보 id 목록
    entry: '',
    confirm: null,       // { student, via }
    busy: false,
    doneTimer: null,
    rosterTimer: null,
    clockTimer: null
  };

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function initialOf(name) {
    var n = String(name || '').trim();
    if (!n) return '?';
    var last = n.slice(-1);
    var code = last.charCodeAt(0);
    if (n.length >= 3 && code >= 0xAC00 && code <= 0xD7A3) return last;
    return n.charAt(0).toUpperCase();
  }
  function isAdult(s) { return String((s && s.class_name) || '').indexOf('성인') >= 0; }
  function todayStatus(s) {
    var t = (s && s.today) || {};
    return (t.status === 'in' || t.status === 'out') ? t.status : 'none';
  }
  function statusLabel(st) { return st === 'in' ? '수련 중' : st === 'out' ? '하원 완료' : '등원 전'; }
  function nextAction(s) {
    var st = todayStatus(s);
    return st === 'in' ? 'out' : (st === 'out' ? 'done' : 'in');
  }

  function rpc(name, params) {
    if (!sb) return Promise.reject(new Error('서버 설정을 불러오지 못했습니다'));
    return sb.rpc(name, params).then(function (res) {
      if (res.error) {
        var e = new Error(res.error.message || '요청에 실패했습니다.');
        e.code = res.error.code || '';
        throw e;
      }
      return res.data;
    });
  }
  function toast(msg) {
    var t = $('#kToast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.classList.remove('show'); }, 2600);
  }

  /* ---------- 시계 ---------- */
  function tickClock() {
    var n = new Date();
    var el = $('#kClock');
    if (el) el.textContent = (n.getMonth() + 1) + '월 ' + n.getDate() + '일 (' + WEEK[n.getDay()] + ') ' + pad(n.getHours()) + ':' + pad(n.getMinutes());
  }

  /* ---------- 관장님 PIN 잠금 게이트 ---------- */
  function loadSessionPin() {
    try {
      var raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return '';
      var o = JSON.parse(raw);
      var p = String((o && o.pin) || '');
      return /^\d{2,8}$/.test(p) ? p : '';
    } catch (e) { return ''; }
  }
  function saveSessionPin(pin) {
    try { localStorage.setItem(SESSION_KEY, JSON.stringify({ pin: String(pin), savedAt: Date.now() })); } catch (e) { /* noop */ }
  }
  function clearSessionPin() {
    try { localStorage.removeItem(SESSION_KEY); } catch (e) { /* noop */ }
  }

  function gateShow(msg) {
    var main = $('#kMain'), gate = $('#kGate'), lock = $('#kLockBtn');
    if (main) main.hidden = true;
    if (gate) gate.hidden = false;
    if (lock) lock.hidden = true;
    var m = $('#kGateMsg');
    if (m) { m.textContent = msg || ''; m.hidden = !msg; }
    setTimeout(function () {
      var i = $('#kGatePin');
      if (i) { i.value = ''; try { i.focus(); } catch (e) { /* noop */ } }
    }, 60);
  }

  function gateSubmit(e) {
    e.preventDefault();
    var pin = ($('#kGatePin').value || '').trim();
    if (!/^\d{2,8}$/.test(pin)) { gateShow('관장님 PIN을 입력해 주세요.'); return; }
    var btn = $('#kGateForm button[type="submit"]');
    if (btn) btn.disabled = true;
    rpc('instructor_roster', { p_pin: pin }).then(function (data) {
      K.pin = pin;
      K.roster = (Array.isArray(data) ? data : []).filter(function (s) { return s.is_active !== false; });
      saveSessionPin(pin);
      unlockUI();
      toast('열렸습니다 · 4자리 출결번호를 입력하세요');
    }).catch(function (err) {
      var m = $('#kGateMsg');
      var msg = (err && err.message) || '';
      m.textContent = /PIN/.test(msg) ? 'PIN이 올바르지 않습니다.' : ('확인에 실패했습니다: ' + msg);
      m.hidden = false;
      var inp = $('#kGatePin');
      if (inp) { inp.value = ''; try { inp.focus(); } catch (e2) { /* noop */ } }
    }).then(function () { if (btn) btn.disabled = false; });
  }

  function unlockUI() {
    var main = $('#kMain'), gate = $('#kGate'), lock = $('#kLockBtn');
    if (gate) gate.hidden = true;
    if (main) main.hidden = false;
    if (lock) lock.hidden = false;
    K.entry = '';
    K.pinFilter = null;
    updateDots();
    setDisplayMsg('번호를 누르면 등원·하원이 처리됩니다');
    renderClassChips();
    renderRoster();
    startRosterRefresh();
  }

  function lockKiosk(silent) {
    clearSessionPin();
    K.pin = '';
    K.roster = [];
    K.entry = '';
    K.pinFilter = null;
    closeConfirm();
    if (K.rosterTimer) { clearInterval(K.rosterTimer); K.rosterTimer = null; }
    clearTimeout(K.doneTimer);
    var done = $('#kDone'); if (done) done.hidden = true;
    gateShow('');
    if (!silent) toast('화면을 잠갔습니다');
  }

  function refreshRoster(silent) {
    if (!K.pin) return Promise.resolve();
    return rpc('instructor_roster', { p_pin: K.pin }).then(function (data) {
      K.roster = (Array.isArray(data) ? data : []).filter(function (s) { return s.is_active !== false; });
      renderClassChips();
      renderRoster();
    }).catch(function (err) {
      if (!silent) toast('명부를 불러오지 못했습니다: ' + ((err && err.message) || err));
    });
  }
  function startRosterRefresh() {
    if (K.rosterTimer) clearInterval(K.rosterTimer);
    K.rosterTimer = setInterval(function () {
      if (!document.hidden && K.pin && $('#kMain') && !$('#kMain').hidden) refreshRoster(true);
    }, 60000);
  }

  /* ---------- 숫자 키패드 ---------- */
  function updateDots() {
    $all('#kDots i').forEach(function (d, i) { d.classList.toggle('on', i < K.entry.length); });
  }
  function setDisplayMsg(text) {
    var el = $('#kDisplayMsg');
    if (el) el.textContent = text;
  }
  function keyPress(key) {
    if (K.busy) return;
    var confirmEl = $('#kConfirm'), doneEl = $('#kDone');
    if (confirmEl && !confirmEl.hidden) return;
    if (doneEl && !doneEl.hidden) return;
    var dots = $('#kDots');
    if (dots) dots.classList.remove('shake');
    if (key === 'clear') {
      K.entry = '';
      updateDots();
      setDisplayMsg('번호를 누르면 등원·하원이 처리됩니다');
      return;
    }
    if (key === 'back') {
      K.entry = K.entry.slice(0, -1);
      updateDots();
      setDisplayMsg('번호를 누르면 등원·하원이 처리됩니다');
      return;
    }
    if (!/^\d$/.test(String(key))) return;
    if (K.entry.length >= 4) return;
    K.entry += String(key);
    updateDots();
    if (K.entry.length === 4) {
      var code = K.entry;
      setDisplayMsg('확인 중…');
      setTimeout(function () { lookupPin(code); }, 120);
    } else {
      setDisplayMsg('번호를 누르면 등원·하원이 처리됩니다');
    }
  }
  function lookupPin(code) {
    var matches = (K.roster || []).filter(function (s) { return String(s.student_pin || '') === code; });
    if (!matches.length) {
      var box = $('#kDots');
      if (box) { box.classList.remove('shake'); void box.offsetWidth; box.classList.add('shake'); }
      setDisplayMsg('등록되지 않은 번호예요. 이름으로 찾거나 관장님께 문의해 주세요.');
      K.entry = '';
      setTimeout(function () {
        if (!K.entry) $all('#kDots i').forEach(function (d) { d.classList.remove('on'); });
      }, 900);
      return;
    }
    if (matches.length > 1) {
      K.entry = '';
      updateDots();
      K.pinFilter = matches.map(function (s) { return s.id; });
      K.classKey = 'all';
      K.query = '';
      var si = $('#kSearchInput');
      if (si) si.value = '';
      setDisplayMsg('같은 번호를 쓰는 관원이 여러 명이에요. 아래에서 이름을 눌러 주세요.');
      renderClassChips();
      renderRoster();
      return;
    }
    K.pinFilter = null;
    openConfirm(matches[0], 'pin');
  }

  /* ---------- 이름 검색 · 부별 빠른 선택 ---------- */
  function classList() {
    var out = ['all'];
    (K.roster || []).forEach(function (s) {
      var c = s.class_name || '기타';
      if (out.indexOf(c) < 0) out.push(c);
    });
    return out;
  }
  function renderClassChips() {
    var box = $('#kClassChips');
    if (!box) return;
    box.innerHTML = classList().map(function (c) {
      var n = c === 'all' ? (K.roster || []).length : (K.roster || []).filter(function (s) { return (s.class_name || '기타') === c; }).length;
      var on = K.classKey === c;
      return '<button type="button" role="tab" class="k-chip' + (on ? ' on' : '') + '" data-class="' + esc(c) + '" aria-selected="' + on + '">' +
        (c === 'all' ? '전체' : esc(c)) + ' <b>' + n + '</b></button>';
    }).join('');
    $all('.k-chip', box).forEach(function (b) {
      b.addEventListener('click', function () {
        K.classKey = b.getAttribute('data-class');
        K.pinFilter = null;
        renderClassChips();
        renderRoster();
      });
    });
  }
  function renderRoster() {
    var box = $('#kRoster');
    if (!box) return;
    var q = String(K.query || '').trim().toLowerCase();
    var list = (K.roster || []).filter(function (s) {
      if (K.pinFilter && K.pinFilter.indexOf(s.id) < 0) return false;
      if (K.classKey !== 'all' && (s.class_name || '기타') !== K.classKey) return false;
      if (q && String(s.name || '').toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    if (!list.length) {
      box.innerHTML = '<div class="k-roster-empty">조건에 맞는 관원이 없습니다.</div>';
      return;
    }
    box.innerHTML = list.map(function (s) {
      var st = todayStatus(s);
      var act = nextAction(s);
      return '<button type="button" class="k-stu" data-sid="' + esc(s.id) + '">' +
        '<span class="k-stu-avatar">' + esc(initialOf(s.name)) + '</span>' +
        '<span class="k-stu-info"><strong>' + esc(s.name) + '</strong><small>' + esc([s.class_name, s.grade].filter(Boolean).join(' · ')) + '</small></span>' +
        '<span class="k-stu-status ' + st + '">' + statusLabel(st) + '</span>' +
        '<span class="k-stu-go">' + (act === 'in' ? '등원' : act === 'out' ? '하원' : '완료') + ' ›</span>' +
      '</button>';
    }).join('');
    $all('.k-stu', box).forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-sid');
        var st = (K.roster || []).filter(function (x) { return x.id === id; })[0];
        if (st) openConfirm(st, 'name');
      });
    });
  }

  /* ---------- 출결 확인 오버레이 ---------- */
  function openConfirm(student, via) {
    K.busy = false;
    K.confirm = { student: student, via: via };
    var act = nextAction(student);
    var who = student.name + (isAdult(student) ? ' 관원님' : ' 어린이');
    $('#kConfirmAvatar').textContent = initialOf(student.name);
    $('#kConfirmName').textContent = who;
    $('#kConfirmSub').textContent = [student.class_name, student.grade].filter(Boolean).join(' · ') + ' · ' + statusLabel(todayStatus(student));
    var actionEl = $('#kConfirmAction');
    var okBtn = $('#kConfirmOk');
    okBtn.disabled = false;
    if (act === 'in') {
      actionEl.textContent = '등원 완료';
      actionEl.className = 'k-confirm-action in';
      okBtn.textContent = '등원 완료';
    } else if (act === 'out') {
      actionEl.textContent = '하원 완료';
      actionEl.className = 'k-confirm-action out';
      okBtn.textContent = '하원 완료';
    } else {
      actionEl.textContent = '오늘 하원까지 마쳤어요';
      actionEl.className = 'k-confirm-action done';
      okBtn.textContent = '확인';
    }
    $('#kConfirm').hidden = false;
    try { okBtn.focus(); } catch (e) { /* noop */ }
  }
  function closeConfirm() {
    var c = $('#kConfirm');
    if (c) c.hidden = true;
    K.confirm = null;
  }
  function cancelConfirm() {
    closeConfirm();
    K.entry = '';
    updateDots();
    setDisplayMsg('번호를 누르면 등원·하원이 처리됩니다');
  }
  function confirmOk() {
    var c = K.confirm;
    if (!c || K.busy) return;
    var s = c.student;
    var who = s.name + (isAdult(s) ? ' 관원님' : ' 어린이');
    if (nextAction(s) === 'done') {
      closeConfirm();
      K.entry = '';
      updateDots();
      showDone(who + ', 오늘 하원까지 마쳤어요', '오늘 출결이 이미 완료되어 있습니다', 2500);
      return;
    }
    K.busy = true;
    var okBtn = $('#kConfirmOk');
    if (okBtn) okBtn.disabled = true;
    var params = { p_pin: K.pin, p_student_id: null, p_student_pin: null };
    if (c.via === 'pin' && s.student_pin) params.p_student_pin = String(s.student_pin);
    else params.p_student_id = s.id;

    rpc('instructor_checkin', params).then(function (res) {
      if (!res || !res.ok) throw new Error('출결 처리에 실패했습니다.');
      var st = res.student || s;
      var nm = st.name || s.name;
      var who2 = nm + (isAdult(st) ? ' 관원님' : ' 어린이');
      var row = (K.roster || []).filter(function (x) { return x.id === s.id; })[0];
      if (row) {
        row.today = row.today || {};
        row.today.status = res.action === 'in' ? 'in' : 'out';
        if (res.action === 'in') row.today.inTime = res.time;
        if (res.action === 'out') row.today.outTime = res.time;
      }
      closeConfirm();
      K.entry = '';
      updateDots();
      if (res.action === 'in' || res.action === 'out') {
        var word = res.action === 'in' ? '등원' : '하원';
        var subTxt = '부모님께 알림 전송' + (res.time ? ' · ' + res.time : '');
        if (res.action === 'in' && res.sticker && res.sticker.awarded) {
          subTxt += ' · ⭐ 출석 스티커 +1' + ((res.sticker.newly_unlocked && res.sticker.newly_unlocked.length) ? ' · 🎉 장비 해금!' : '');
        }
        showDone(who2 + ', ' + word + ' 완료!', subTxt, 3000);
        sendPush(s.id, res.action);
      } else {
        showDone(who2 + ', 오늘 하원까지 마쳤어요', '오늘 출결이 이미 완료되어 있습니다', 2600);
      }
      renderClassChips();
      renderRoster();
    }).catch(function (err) {
      closeConfirm();
      K.entry = '';
      updateDots();
      setDisplayMsg('처리하지 못했습니다: ' + ((err && err.message) || err));
      toast('출결 처리 실패: ' + ((err && err.message) || err));
    }).then(function () {
      K.busy = false;
      var b = $('#kConfirmOk');
      if (b) b.disabled = false;
    });
  }

  /* 처리 직후 학부모/아이 폰으로 웹 푸시 발송 (send-push Edge Function) */
  function sendPush(studentId, action) {
    if (!sb || !sb.functions || !sb.functions.invoke) return;
    sb.functions.invoke('send-push', { body: { pin: K.pin, student_id: studentId, action: action } })
      .then(function (res) {
        if (res && res.data && typeof res.data.sent === 'number' && res.data.sent > 0) {
          var sub = $('#kDoneSub');
          var done = $('#kDone');
          if (sub && done && !done.hidden) sub.textContent = '부모님께 알림 전송 완료 · ' + res.data.sent + '건';
        }
      })
      .catch(function () { /* 알림 실패가 출결 처리를 막지 않는다 */ });
  }

  /* ---------- 완료 배너 (3초) ---------- */
  function showDone(title, sub, ms) {
    $('#kDoneTitle').textContent = title;
    $('#kDoneSub').textContent = sub;
    $('#kDone').hidden = false;
    clearTimeout(K.doneTimer);
    K.doneTimer = setTimeout(function () {
      $('#kDone').hidden = true;
      K.entry = '';
      updateDots();
      setDisplayMsg('번호를 누르면 등원·하원이 처리됩니다');
      var si = $('#kSearchInput');
      if (si && si.value) {
        si.value = '';
        K.query = '';
        K.pinFilter = null;
        renderRoster();
      }
    }, ms || 3000);
  }

  /* ---------- 이벤트 ---------- */
  function bind() {
    $('#kGateForm').addEventListener('submit', gateSubmit);
    $('#kLockBtn').addEventListener('click', function () { lockKiosk(false); });
    $('#kKeypad').addEventListener('click', function (e) {
      var t = e.target;
      while (t && t !== e.currentTarget && !(t.getAttribute && t.hasAttribute('data-key'))) t = t.parentNode;
      if (t && t !== e.currentTarget && t.getAttribute) keyPress(t.getAttribute('data-key'));
    });
    $('#kSearchInput').addEventListener('input', function (e) {
      K.query = e.target.value || '';
      K.pinFilter = null;
      renderRoster();
    });
    $('#kConfirmCancel').addEventListener('click', cancelConfirm);
    $('#kConfirmOk').addEventListener('click', confirmOk);
    $('#kConfirm').addEventListener('click', function (e) {
      if (e.target === e.currentTarget) cancelConfirm();
    });
    document.addEventListener('keydown', function (e) {
      var gate = $('#kGate');
      if (gate && !gate.hidden) return;
      var confirmEl = $('#kConfirm');
      if (confirmEl && !confirmEl.hidden) {
        if (e.key === 'Escape') cancelConfirm();
        if (e.key === 'Enter') { e.preventDefault(); confirmOk(); }
        return;
      }
      var doneEl = $('#kDone');
      if (doneEl && !doneEl.hidden) return;
      if (/^[0-9]$/.test(e.key)) keyPress(e.key);
      else if (e.key === 'Backspace') { e.preventDefault(); keyPress('back'); }
      else if (e.key === 'Escape') keyPress('clear');
    });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && K.pin && $('#kMain') && !$('#kMain').hidden) refreshRoster(true);
    });
  }

  function boot() {
    tickClock();
    K.clockTimer = setInterval(tickClock, 15000);
    bind();
    var saved = loadSessionPin();
    if (!saved) { gateShow(''); return; }
    rpc('instructor_roster', { p_pin: saved }).then(function (data) {
      K.pin = saved;
      K.roster = (Array.isArray(data) ? data : []).filter(function (s) { return s.is_active !== false; });
      unlockUI();
    }).catch(function () {
      clearSessionPin();
      gateShow('');
    });
  }

  boot();
})();
