/* 진성검도관 홈페이지 — 헤더 · 모바일 메뉴 · 스크롤 등장 · 문의 폼(시안) */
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

  /* ----- 체험·입관 문의 폼 (시안: 실제 전송 없음) ----- */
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
      result.className = 'form-result';
      result.innerHTML =
        '<strong>문의 내용을 확인했습니다. (시안용 · 실제 전송 안 됨)</strong>' +
        escapeHtml(name) + ' 님 · ' + escapeHtml(phone) + ' · ' + escapeHtml(who) +
        (message ? '<br>“' + escapeHtml(message) + '”' : '') +
        '<br>실제 서비스에서는 이 내용이 도장으로 접수되며, 지금은 <a href="tel:0624470606" style="font-weight:800;text-decoration:underline">062-447-0606</a>으로 전화 주세요.';
      result.hidden = false;
      result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }

  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
})();
