/* 진성검도관 홈페이지 — 헤더 · 모바일 메뉴 · 스크롤 등장 · 문의 폼(Supabase inquiries 저장) */
(function () {
  'use strict';

  var header = document.getElementById('siteHeader');
  var toggle = document.getElementById('menuToggle');
  var menu = document.getElementById('mobileMenu');

  /* ----- 헤더 상태 (스크롤 / 메뉴 열림) ----- */
  function syncHeader() {
    var scrolled = window.scrollY > 24;
    header.classList.toggle('scrolled', scrolled);
  }
  syncHeader();
  window.addEventListener('scroll', syncHeader, { passive: true });

  /* ----- 모바일 메뉴 ----- */
  function closeMenu() {
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', '메뉴 열기');
    menu.hidden = true;
    header.classList.remove('menu-open');
  }
  toggle.addEventListener('click', function () {
    var open = toggle.getAttribute('aria-expanded') === 'true';
    if (open) {
      closeMenu();
      return;
    }
    toggle.setAttribute('aria-expanded', 'true');
    toggle.setAttribute('aria-label', '메뉴 닫기');
    menu.hidden = false;
    header.classList.add('menu-open');
  });
  menu.addEventListener('click', function (e) {
    if (e.target.closest('a')) closeMenu();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeMenu();
  });
  window.addEventListener('resize', function () {
    if (window.innerWidth > 960) closeMenu();
  });

  /* ----- 스크롤 등장 효과 ----- */
  var reveals = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('in');
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    reveals.forEach(function (el) { io.observe(el); });
  } else {
    reveals.forEach(function (el) { el.classList.add('in'); });
  }

  /* ----- 체험·입관 문의 폼 → Supabase inquiries 저장 ----- */
  var form = document.getElementById('inquiryForm');
  var result = document.getElementById('formResult');
  if (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var data = new FormData(form);
      var name = String(data.get('name') || '').trim();
      var phone = String(data.get('phone') || '').trim();
      var who = String(data.get('who') || '');
      var message = String(data.get('message') || '').trim();

      if (!name || !phone) {
        result.className = 'form-result is-error';
        result.innerHTML = '<strong>입력이 필요합니다.</strong>보호자 성함과 연락처를 적어 주세요.';
        result.hidden = false;
        return;
      }
      if (phone.replace(/\D/g, '').length < 9) {
        result.className = 'form-result is-error';
        result.innerHTML = '<strong>연락처를 확인해 주세요.</strong>전화번호를 정확히 적어 주세요.';
        result.hidden = false;
        return;
      }

      var btn = document.getElementById('inquirySubmit');
      if (btn) { btn.disabled = true; btn.textContent = '접수 중…'; }
      result.hidden = true;

      submitInquiry({ name: name, phone: phone, who: who, message: message }).then(function () {
        result.className = 'form-result';
        result.innerHTML =
          '<strong>문의가 접수되었습니다.</strong>' +
          escapeHtml(name) + ' 님 · ' + escapeHtml(phone) +
          '<br>확인 후 도장에서 연락드립니다. 급한 문의는 <a href="tel:0624470606" style="font-weight:800;text-decoration:underline">062-447-0606</a>으로 전화 주세요.';
        result.hidden = false;
        form.reset();
        result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }).catch(function () {
        result.className = 'form-result is-error';
        result.innerHTML =
          '<strong>접수에 실패했습니다.</strong>잠시 후 다시 시도하시거나 <a href="tel:0624470606" style="font-weight:800;text-decoration:underline">062-447-0606</a>으로 전화 주세요.';
        result.hidden = false;
      }).then(function () {
        if (btn) { btn.disabled = false; btn.textContent = '문의 접수하기'; }
      });
    });
  }

  function submitInquiry(row) {
    var cfg = window.JINSEONG_SUPABASE || {};
    if (!cfg.url || !cfg.anonKey || cfg.anonKey.indexOf('__') === 0) {
      return Promise.reject(new Error('Supabase 설정 없음'));
    }
    return fetch(cfg.url + '/rest/v1/inquiries', {
      method: 'POST',
      headers: {
        'apikey': cfg.anonKey,
        'Authorization': 'Bearer ' + cfg.anonKey,
        'Content-Type': 'application/json',
        'Prefer': 'return=minimal'
      },
      body: JSON.stringify(row)
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (t) { throw new Error(t || ('HTTP ' + res.status)); });
      }
      return true;
    });
  }

  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
})();
