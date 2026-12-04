// ==========================================================================
// 00-ui-prefs.js
// Preferências de aparência: tema (claro / escuro) e posição das abas
// (no topo / na lateral). Carregado SEM defer, dentro do <head>, para
// aplicar as escolhas salvas antes da primeira pintura -- assim a página
// não pisca no tema errado ao abrir.
//
// As escolhas ficam no localStorage deste navegador. Em contextos onde o
// armazenamento não está disponível (modo privado restrito, etc.) o site
// funciona igual, só não lembra a escolha.
// ==========================================================================

(function () {
  const KEY_THEME = 'fcg.theme';
  const KEY_NAV = 'fcg.nav';
  const root = document.documentElement;

  function load(key) { try { return localStorage.getItem(key); } catch (_) { return null; } }
  function save(key, val) { try { localStorage.setItem(key, val); } catch (_) {} }

  // Padrão: escuro + abas no topo (o mais próximo do visual de antes).
  let theme = load(KEY_THEME);
  if (theme !== 'light' && theme !== 'dark') theme = 'dark';
  let nav = load(KEY_NAV);
  if (nav !== 'side' && nav !== 'top') nav = 'top';
  root.dataset.theme = theme;
  root.dataset.nav = nav;

  // Avisa o resto do app (altura do header, tamanho do mapa) que o layout mudou.
  function relayout() {
    requestAnimationFrame(() => {
      window.dispatchEvent(new Event('resize'));
      if (typeof map !== 'undefined' && map && map.invalidateSize) map.invalidateSize();
    });
  }

  function syncButtons() {
    const t = document.getElementById('themeToggle');
    if (t) {
      const next = root.dataset.theme === 'dark' ? 'claro' : 'escuro';
      t.title = `Mudar para o modo ${next}`;
      t.setAttribute('aria-label', t.title);
    }
    const n = document.getElementById('navToggle');
    if (n) {
      n.title = root.dataset.nav === 'top' ? 'Mover abas para a lateral' : 'Mover abas para o topo';
      n.setAttribute('aria-label', n.title);
    }
  }

  window.toggleTheme = function () {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    save(KEY_THEME, root.dataset.theme);
    syncButtons();
  };

  window.toggleNavPosition = function () {
    root.dataset.nav = root.dataset.nav === 'top' ? 'side' : 'top';
    save(KEY_NAV, root.dataset.nav);
    syncButtons();
    relayout();
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', syncButtons, { once: true });
  } else {
    syncButtons();
  }
})();
