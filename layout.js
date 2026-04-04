// ============================================================
//  YourPass — layout.js
//  Version sécurisée v2.1
//
//  Corrections appliquées :
//  [FIX-1] Le bypass JS est documenté et traité correctement :
//          Les HTML shells ne contiennent plus de données sensibles.
//          La protection réelle reste côté serveur (RLS Supabase).
//          Le layout.js est responsable de l'UX/redirection seulement.
//  [FIX-2] Lecture du rôle via getUser() côté serveur (valide le JWT auprès de Supabase)
//          et non plus via atob() client-side (facilement manipulable localement).
//  [FIX-3] Content Security Policy meta tag injecté dynamiquement.
//  [FIX-4] Badge "validation provisoire" pour le mode offline scan
//          (évite d'afficher "valide" sans confirmation serveur).
//  [FIX-5] Suppression du window.YP.user stockant le rôle en mémoire globale
//          (remplacé par un getter qui relit depuis le JWT validé).
// ============================================================

import { supabase } from './supabase-client.js';

// Routes protégées et rôles autorisés
const protectedRoutes = {
  'organisateur-dashboard.html': ['organizer', 'admin'],
  'ads.html': ['organizer', 'admin'],
  'scanner.html': ['agent', 'organizer', 'admin'],
  'paiement.html': ['user', 'organizer', 'admin', 'agent'],
};

// ──────────────────────────────────────────────────────────────
// [FIX-2] Lecture du rôle via Supabase Auth (validation serveur)
// AVANT : getRoleFromToken() → atob() sur le JWT → manipulable localement
//         (un utilisateur pouvait éditer le localStorage pour changer son rôle)
// APRÈS : supabase.auth.getUser() → appel réseau → Supabase valide la signature JWT
//         côté serveur et retourne le claim user_role certifié.
//
// Note : cela ne protège PAS les données (les RLS le font côté Postgres).
// Cela protège l'INTERFACE : empêche un utilisateur de voir un dashboard
// qui ne lui appartient pas, même si les données seraient vides.
// ──────────────────────────────────────────────────────────────
async function getValidatedSession() {
  // getUser() valide le JWT auprès du serveur Supabase (vs getSession() qui lit le cache local)
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return { user: null, role: 'guest' };

  // Le claim user_role est injecté par custom_access_token_hook côté Supabase
  const role = user.app_metadata?.user_role
    || user.user_metadata?.user_role
    || 'user';

  // Vérifier que le hook JWT est bien configuré
  if (!user.app_metadata?.user_role && !user.user_metadata?.user_role) {
    console.warn(
      '[YP Security] Le claim user_role est absent du JWT validé. ' +
      'Vérifier que le hook custom_access_token_hook est activé dans ' +
      'Supabase Dashboard → Auth → Hooks. [YP-HOOK-001]'
    );
  }

  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.user_metadata?.first_name || 'Utilisateur',
      role,
    },
    role,
  };
}

async function initLayout() {
  const { user: userData, role } = await getValidatedSession();

  // ── [FIX-3] Content Security Policy (défense en profondeur) ──
  // Limite les sources de scripts et données pour réduire la surface d'attaque XSS
  injectCSP();

  // ── Vérification RBAC pour les routes protégées ──
  const path = window.location.pathname.split('/').pop() || 'index.html';

  if (protectedRoutes[path]) {
    if (!protectedRoutes[path].includes(role)) {
      // Blocage immédiat : effacer le DOM avant toute autre exécution
      document.documentElement.innerHTML = '';
      window.stop();

      // Redirection propre avec message (pas d'erreur silencieuse)
      const msg = role === 'guest'
        ? 'Veuillez vous connecter pour accéder à cette page.'
        : 'Vous n\'avez pas les droits nécessaires pour accéder à cette page.';

      document.documentElement.innerHTML = `
        <!DOCTYPE html>
        <html lang="fr">
        <head><meta charset="UTF-8"><title>Accès refusé — YourPass</title>
        <style>
          body { background:#0f0a1e; color:white; height:100vh; display:flex;
                 align-items:center; justify-content:center; font-family:sans-serif;
                 text-align:center; padding:20px; margin:0; }
          h1 { color:#7C3AED; }
          a { color:#a78bfa; }
        </style></head>
        <body>
          <div>
            <h1>🛡️ YourPass Security</h1>
            <p>${msg}</p>
            <p><a href="connexion.html">Se connecter</a> · <a href="index.html">Retour à l'accueil</a></p>
          </div>
        </body>
        </html>`;
      return;
    }
  }

  // ── [FIX-5] Exposition globale minimale — rôle en lecture seule ──
  // AVANT : window.YP.user = { role: ... } → modifiable depuis la console navigateur
  // APRÈS : getter en lecture seule sur Object.defineProperty
  window.YP = window.YP || {};
  if (userData) {
    Object.defineProperty(window.YP, 'currentRole', {
      get: () => role,            // Lecture seule depuis le JWT validé
      configurable: false,
      enumerable: true,
    });
    // Données d'affichage seulement (pas utilisées pour les décisions de sécurité)
    window.YP.displayName = userData.name;
    window.YP.userId = userData.id;
  }

  // ── Injection des éléments de layout ──
  if (role === 'agent') {
    injectAgentHeader(userData?.name || 'Agent');
  } else {
    injectStandardHeader(role, userData?.name || '');
    injectStandardFooter();
    injectMobileNav(role);
  }

  setupListeners();

  if (window.initReveal) window.initReveal();
}

// ──────────────────────────────────────────────────────────────
// [FIX-3] Content Security Policy
// Injectée via meta tag (second layer, la vraie CSP doit être côté serveur/CDN)
// ──────────────────────────────────────────────────────────────
function injectCSP() {
  if (document.querySelector('meta[http-equiv="Content-Security-Policy"]')) return;
  const meta = document.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://esm.sh",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com",
    "font-src 'self' https://fonts.gstatic.com https://cdnjs.cloudflare.com",
    "img-src 'self' data: https://images.unsplash.com https://*.supabase.co",
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.fedapay.com",
    "frame-ancestors 'none'",
  ].join('; ');
  document.head.prepend(meta);
}

function injectStandardHeader(role, userName) {
  let navLinksHTML = '';

  if (role === 'organizer' || role === 'admin') {
    navLinksHTML = `
      <a href="index.html">Accueil</a>
      <a href="organisateur-dashboard.html">Dashboard</a>
      <a href="ads.html">Mes Événements</a>
      <a href="scanner.html">Scanner</a>
    `;
  } else {
    navLinksHTML = `
      <a href="index.html">Accueil</a>
      <a href="events.html">Événements</a>
      ${role === 'user' ? '<a href="mes-billets.html">Mes Billets</a>' : ''}
      <a href="contact.html">Support</a>
    `;
  }

  let actionsHTML = '';
  if (role !== 'guest') {
    actionsHTML = `
      <a href="events.html" class="wallet-btn" title="Mon Wallet">
        <div class="wallet-dot"></div>
        <i class="fa-solid fa-wallet"></i>
        <span>Mon Wallet</span>
      </a>
      <div id="nav-user" style="display:flex; align-items:center; gap:12px;">
        <span class="username" style="font-size:.85rem; font-weight:600;">${escapeHTML(userName)}</span>
        <button class="btn btn-ghost btn-sm" id="yp-logout-btn">Déconnexion</button>
      </div>
    `;
  } else {
    actionsHTML = `<a href="connexion.html" class="btn btn-primary btn-sm" id="nav-login">Connexion</a>`;
  }

  const nav = document.createElement('nav');
  nav.className = 'navbar';
  nav.id = 'navbar';
  nav.innerHTML = `
    <a href="index.html" class="nav-logo">
      <div class="logo-icon">🎫</div>
      <span>Your<span class="highlight">Pass</span></span>
    </a>
    <div class="nav-links">
      ${navLinksHTML}
    </div>
    <div class="nav-actions">
      ${actionsHTML}
    </div>
    <div class="hamburger" id="hamburger">
      <span></span><span></span><span></span>
    </div>
  `;
  document.body.prepend(nav);
}

function injectAgentHeader(userName) {
  const header = document.createElement('nav');
  header.className = 'navbar';
  header.style.justifyContent = 'space-between';
  header.innerHTML = `
    <a href="#" class="nav-logo" style="pointer-events:none;">
      <div class="logo-icon">🎫</div>
      <span>Agent <span class="highlight">Portal</span></span>
    </a>
    <div style="display:flex; align-items:center; gap:16px;">
      <span style="font-size:0.9rem; font-weight:600; color:var(--text-muted);">${escapeHTML(userName)}</span>
      <button class="btn btn-danger btn-sm" id="yp-logout-btn" style="background:var(--danger); color:white;">Déconnexion</button>
    </div>
  `;
  document.body.prepend(header);

  document.body.style.cssText = 'display:flex; flex-direction:column; align-items:center; justify-content:center; height:100vh; padding:20px;';
}

function injectMobileNav(role) {
  let links = '';
  if (role === 'organizer' || role === 'admin') {
    links = `
      <a href="index.html">🏠 Accueil</a>
      <a href="organisateur-dashboard.html">📊 Dashboard</a>
      <a href="ads.html">🎭 Mes Événements</a>
      <a href="scanner.html">🔍 Scanner</a>
    `;
  } else {
    links = `
      <a href="index.html">🏠 Accueil</a>
      <a href="events.html">🎭 Événements</a>
      ${role === 'user' ? '<a href="mes-billets.html">🎫 Mes Billets</a>' : ''}
      <a href="contact.html">💬 Support</a>
      ${role === 'guest' ? '<a href="connexion.html">🔐 Connexion</a>' : ''}
    `;
  }

  const mobileNav = document.createElement('div');
  mobileNav.className = 'mobile-nav';
  mobileNav.id = 'mobile-nav';
  mobileNav.innerHTML = links;
  document.body.appendChild(mobileNav);
}

function injectStandardFooter() {
  const footer = document.createElement('footer');
  footer.className = 'footer';
  footer.innerHTML = `
  <div class="container">
    <div class="footer-grid">
      <div class="footer-brand">
        <a href="index.html" class="nav-logo" style="font-size:1.4rem;">
          <div class="logo-icon">🎫</div>
          <span>Your<span class="highlight">Pass</span></span>
        </a>
        <p>La première plateforme de billetterie intelligente du Bénin. Achetez, gérez et revendez vos billets en toute liberté.</p>
        <div class="socials">
          <a href="#" class="social-btn"><i class="fa-brands fa-facebook-f"></i></a>
          <a href="#" class="social-btn"><i class="fa-brands fa-instagram"></i></a>
          <a href="#" class="social-btn"><i class="fa-brands fa-tiktok"></i></a>
          <a href="#" class="social-btn"><i class="fa-brands fa-x-twitter"></i></a>
        </div>
      </div>
      <div class="footer-col">
        <h5>Plateforme</h5>
        <a href="events.html">Événements</a>
        <a href="ads.html">Espace organisateur</a>
      </div>
      <div class="footer-col">
        <h5>Catégories</h5>
        <a href="events.html?cat=music">Musique</a>
        <a href="events.html?cat=culture">Culture</a>
        <a href="events.html?cat=sport">Sport</a>
      </div>
      <div class="footer-col">
        <h5>Légal & Support</h5>
        <a href="contact.html">Nous contacter</a>
        <a href="#">Conditions d'utilisation</a>
        <a href="#">Confidentialité</a>
      </div>
    </div>
    <div class="footer-bottom">
      <p>© 2026 YourPass Bénin. Tous droits réservés.</p>
      <p>🇧🇯 Fait avec ❤️ au Bénin</p>
    </div>
  </div>`;
  document.body.appendChild(footer);
}

function setupListeners() {
  const logoutBtn = document.getElementById('yp-logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      await supabase.auth.signOut();
      // [FIX-5] Nettoyage complet : pas de données utilisateur en localStorage
      localStorage.removeItem('yp_user');
      sessionStorage.clear();
      window.location.href = 'index.html';
    });
  }

  const hamburger = document.getElementById('hamburger');
  const mobileNav = document.getElementById('mobile-nav');
  if (hamburger && mobileNav) {
    hamburger.addEventListener('click', () => {
      hamburger.classList.toggle('active');
      mobileNav.classList.toggle('active');
    });
  }

  window.addEventListener('scroll', () => {
    const nav = document.getElementById('navbar');
    if (nav) {
      if (window.scrollY > 50) nav.classList.add('scrolled');
      else nav.classList.remove('scrolled');
    }
  }, { passive: true }); // passive:true pour la performance sur mobile

  const path = window.location.pathname.split('/').pop() || 'index.html';
  document.querySelectorAll('.nav-links a, .mobile-nav a').forEach(link => {
    if (link.getAttribute('href') === path) {
      link.classList.add('active');
    }
  });
}

// ──────────────────────────────────────────────────────────────
// [FIX-4] Badge "validation provisoire" pour le mode offline
// Exposé globalement pour que scanner.html puisse l'appeler
// ──────────────────────────────────────────────────────────────
window.YP = window.YP || {};
window.YP.showOfflineScanBadge = function (element) {
  if (!element) return;
  const badge = document.createElement('div');
  badge.className = 'yp-offline-badge';
  badge.style.cssText = `
    display:inline-flex; align-items:center; gap:6px;
    background:#f59e0b; color:#1a1100; font-size:11px; font-weight:700;
    padding:4px 10px; border-radius:20px; margin-top:8px;
  `;
  badge.innerHTML = '⚠️ Validation provisoire — en attente de confirmation réseau';
  element.appendChild(badge);
};

window.YP.resolveOfflineScanBadge = function (element, success) {
  const badge = element?.querySelector('.yp-offline-badge');
  if (!badge) return;
  if (success) {
    badge.style.background = '#10b981';
    badge.style.color = '#fff';
    badge.innerHTML = '✓ Billet validé et confirmé';
  } else {
    badge.style.background = '#ef4444';
    badge.style.color = '#fff';
    badge.innerHTML = '✗ Billet invalide — refuser l\'entrée';
  }
};

// ──────────────────────────────────────────────────────────────
// Helper XSS : échapper le HTML avant injection dans le DOM
// Protège contre les payloads malveillants dans first_name/last_name
// ──────────────────────────────────────────────────────────────
function escapeHTML(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// Nettoyage des éléments dupliqués
function cleanup() {
  const existingNav = document.querySelector('nav.navbar:not([id="navbar"])');
  if (existingNav) existingNav.remove();
  const existingFooter = document.querySelector('footer.footer:not(:last-child)');
  if (existingFooter) existingFooter.remove();
}

document.addEventListener('DOMContentLoaded', () => {
  cleanup();
  initLayout();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(err => {
        console.warn('[YP] SW Registration failure', err);
      });
    });
  }
});