import { supabase } from './supabase-client.js';

// --- RBAC Protection ---
const protectedRoutes = {
  'organisateur-dashboard.html': ['organizer', 'admin'],
  'ads.html': ['organizer', 'admin'],
  'scanner.html': ['agent', 'organizer', 'admin'],
  'paiement.html': ['user', 'organizer', 'admin']
};

// Helper to parse JWT without external library
function getRoleFromToken(token) {
  try {
    const base64Url = token.split('.')[1];
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const jsonPayload = decodeURIComponent(atob(base64).split('').map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join(''));
    return JSON.parse(jsonPayload).user_role || 'user';
  } catch (e) {
    return 'guest';
  }
}

async function initLayout() {
  const { data: { session } } = await supabase.auth.getSession();
  let role = 'guest';
  let userData = null;

  if (session) {
    // P0: Zero-Trust RBAC - Read role from JWT Claim, not metadata
    role = getRoleFromToken(session.access_token);
    
    // Audit: Detect if Custom Access Token Hook is missing
    const jwtHasRoleClaim = session.access_token.split('.').length === 3 &&
      (() => { try { return JSON.parse(atob(session.access_token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).user_role !== undefined; } catch(e) { return false; } })();

    if (!jwtHasRoleClaim) {
      console.warn('[YP Security] Le claim user_role est absent du JWT. Le hook custom_access_token_hook n\'est probablement pas activé dans Supabase Dashboard (Auth → Hooks). Le RBAC est inopérant.');
      const currentPath = window.location.pathname.split('/').pop() || 'index.html';
      if (protectedRoutes[currentPath]) {
        document.documentElement.innerHTML = '<div style="background:#1a1133; color:white; height:100vh; display:flex; align-items:center; justify-content:center; font-family:sans-serif; text-align:center; padding:20px;"><div><h1 style="color:#7C3AED;">🛡️ YourPass Security</h1><p>Erreur de configuration : contactez l\'administrateur. [YP-HOOK-001]</p></div></div>';
        return;
      }
    }
    
    userData = {
      id: session.user.id,
      email: session.user.email,
      name: session.user.user_metadata?.first_name || 'Utilisateur',
      role: role
    };

    // Store globally for other scripts
    window.YP = window.YP || {};
    window.YP.user = userData;
  }

  // Check RBAC Route
  const path = window.location.pathname.split('/').pop() || 'index.html';
  
  if (protectedRoutes[path]) {
    if (!protectedRoutes[path].includes(role)) {
      // P0 Kill-switch: Block execution immediately
      console.error("Access Denied: Zero-Trust Violation");
      document.documentElement.innerHTML = ""; // Clear DOM
      window.stop();
      window.location.href = 'index.html';
      return; 
    }
  }

  // --- Inject Layout elements ---
  if (role === 'agent') {
    injectAgentHeader(userData.name);
  } else {
    injectStandardHeader(role, userData?.name || '');
    injectStandardFooter();
    injectMobileNav(role);
  }

  setupListeners();
  
  // Re-run reveal animations from main.js if it exists
  if (window.initReveal) window.initReveal();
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
        <span class="username" style="font-size:.85rem; font-weight:600;">${userName}</span>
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
      <span style="font-size:0.9rem; font-weight:600; color:var(--text-muted);">${userName}</span>
      <button class="btn btn-danger btn-sm" id="yp-logout-btn" style="background:var(--danger); color:white;">Déconnexion</button>
    </div>
  `;
  document.body.prepend(header);
  
  // Custom styles for agent body
  document.body.style.display = 'flex';
  document.body.style.flexDirection = 'column';
  document.body.style.alignItems = 'center';
  document.body.style.justifyContent = 'center';
  document.body.style.height = '100vh';
  document.body.style.padding = '20px';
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
      localStorage.removeItem('yp_user');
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

  // Handle scroll effect for navbar
  window.addEventListener('scroll', () => {
    const nav = document.getElementById('navbar');
    if (nav) {
      if (window.scrollY > 50) nav.classList.add('scrolled');
      else nav.classList.remove('scrolled');
    }
  });

  // Set active link
  const path = window.location.pathname.split('/').pop() || 'index.html';
  document.querySelectorAll('.nav-links a, .mobile-nav a').forEach(link => {
    if (link.getAttribute('href') === path) {
      link.classList.add('active');
    }
  });
}

// Initial cleanup: remove any hardcoded nav/footer that might have been skipped by the script
function cleanup() {
  const existingNav = document.querySelector('nav.navbar:not([id="navbar"])');
  if (existingNav) existingNav.remove();
  const existingFooter = document.querySelector('footer.footer:not(:last-child)');
  if (existingFooter) existingFooter.remove();
}

document.addEventListener('DOMContentLoaded', () => {
  cleanup();
  initLayout();
  
  // Universal Service Worker Registration for P0 Resilience
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(err => {
        // Silent catch but logs in dev
        console.warn('SW Registration failure', err);
      });
    });
  }
});
