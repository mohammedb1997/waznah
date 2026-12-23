/* =====================================================================
   وزنة كتطبيق (PWA): تسجيل Service Worker + زر التثبيت + تلميح الآيفون
===================================================================== */
(function () {
  'use strict';

  // ---- Service Worker: يشتغل بدون نت بآخر نسخة محفوظة ----
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function (err) {
        console.warn('[Waznah] تعذّر تسجيل Service Worker:', err);
      });
    });
  }

  var standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  if (standalone) return;

  // ---- زر التثبيت (أندرويد، ويندوز، ماك، لينكس على متصفحات Chromium) ----
  var installBtn = document.getElementById('installBtn');
  var deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    if (installBtn) installBtn.classList.add('show');
  });
  if (installBtn) {
    installBtn.addEventListener('click', function () {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      deferredPrompt.userChoice.finally(function () {
        deferredPrompt = null;
        installBtn.classList.remove('show');
      });
    });
  }
  window.addEventListener('appinstalled', function () {
    if (installBtn) installBtn.classList.remove('show');
  });

  // ---- الآيفون/الآيباد: ما فيه زر تثبيت، فنعرض تلميح مرة وحدة ----
  var ua = navigator.userAgent || '';
  var isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var isSafari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua);
  var tip = document.getElementById('iosInstallTip');
  var KEY = 'waznah_ios_tip_dismissed';
  var dismissed = false;
  try { dismissed = localStorage.getItem(KEY) === '1'; } catch (e) {}
  if (isIOS && isSafari && tip && !dismissed) {
    setTimeout(function () { tip.classList.add('show'); }, 2500);
    var close = document.getElementById('iosInstallClose');
    if (close) close.addEventListener('click', function () {
      tip.classList.remove('show');
      try { localStorage.setItem(KEY, '1'); } catch (e) {}
    });
  }
})();
