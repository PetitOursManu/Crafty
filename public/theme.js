// Thème appliqué avant le premier affichage (script classique dans <head>, pas de flash).
// Choix : 'light' (défaut), 'dark' ou 'system'. Mémorisé dans ce navigateur, synchronisé avec le compte par ui.js.
(function () {
  var KEY = 'craft-theme';
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function read() { try { return localStorage.getItem(KEY) || 'light'; } catch (e) { return 'light'; } }
  function apply(choice) {
    var dark = choice === 'dark' || (choice === 'system' && mq && mq.matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme-choice', choice);
    // Barre du navigateur (téléphone) de la couleur du fond (--bg de ui.css).
    var meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.setAttribute('content', dark ? '#1b1411' : '#fef9f6');
  }
  apply(read());
  // Interface en anglais : page masquée jusqu'à la traduction de ses textes (public/i18n.js), une seconde au plus.
  try {
    var l = String((navigator.languages && navigator.languages[0]) || navigator.language || 'fr').toLowerCase();
    if (l.indexOf('fr') !== 0) {
      document.documentElement.classList.add('i18n-pending');
      setTimeout(function () { document.documentElement.classList.remove('i18n-pending'); }, 1000);
    }
  } catch (e) {}
  if (mq && mq.addEventListener) mq.addEventListener('change', function () { if (read() === 'system') apply('system'); });
  window.craftTheme = {
    get: read,
    set: function (choice) {
      try { localStorage.setItem(KEY, choice); } catch (e) {}
      apply(choice);
      window.dispatchEvent(new CustomEvent('craft-theme-change', { detail: choice }));
    },
  };
})();
