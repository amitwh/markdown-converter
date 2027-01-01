const { initSidebarResizer } = require('./sidebar-resizer');

class SidebarManager {
  constructor() {
    this.sidebar = document.getElementById('sidebar');
    this.panelContent = document.getElementById('sidebar-panel-content');
    this.panelTitle = document.querySelector('.sidebar-panel-title');
    this.activePanel = null;
    this.panels = new Map();
    this.setupEventListeners();
    this.resizer = initSidebarResizer({
      sidebar: this.sidebar,
      handle: document.getElementById('sidebar-resizer'),
    });
  }

  setupEventListeners() {
    document.querySelectorAll('.sidebar-icon').forEach((btn) => {
      btn.addEventListener('click', () => this.togglePanel(btn.dataset.panel));
      btn.setAttribute('aria-pressed', btn.classList.contains('active') ? 'true' : 'false');
    });
    document
      .querySelector('.sidebar-panel-close')
      ?.addEventListener('click', () => this.collapse());
  }

  /**
   * Register a sidebar panel. Core panels (explorer/git/…) get their icons
   * from index.html; plugins pass an `icon` (inline SVG string) and a rail
   * button is created for them automatically so their panel is reachable
   * without editing the app shell.
   *
   * @param {string} name Panel id
   * @param {object} opts { title, render, icon? }
   */
  registerPanel(name, { title, render, icon }) {
    this.panels.set(name, { title, render });

    if (icon && !document.querySelector(`.sidebar-icon[data-panel="${name}"]`)) {
      this.addIcon(name, { title, icon });
    }
  }

  /**
   * Append an icon button to the sidebar rail for a registered panel.
   * Idempotent — re-registering a plugin won't duplicate its icon.
   */
  addIcon(name, { title, icon }) {
    const btn = document.createElement('button');
    btn.className = 'sidebar-icon';
    btn.dataset.panel = name;
    btn.title = title || name;
    btn.setAttribute('aria-label', title || name);
    btn.setAttribute('aria-pressed', 'false');
    btn.innerHTML = icon;
    btn.addEventListener('click', () => this.togglePanel(name));
    this.sidebar?.querySelector('.sidebar-icons')?.appendChild(btn) ||
      this.sidebar?.appendChild(btn);
    // Plugin panels pass Lucide placeholders; replace them immediately when the
    // Lucide bundle is present (the app-wide observer also catches late mounts).
    if (
      typeof window !== 'undefined' &&
      window.Lucide &&
      typeof window.Lucide.refresh === 'function'
    ) {
      window.Lucide.refresh(btn);
    }
  }

  togglePanel(name) {
    if (this.activePanel === name) {
      this.collapse();
    } else {
      this.expand(name);
    }
  }

  expand(name) {
    const panel = this.panels.get(name);
    if (!panel) return;
    this.sidebar.classList.remove('collapsed');
    this.panelTitle.textContent = panel.title;
    this.panelContent.innerHTML = '';
    panel.render(this.panelContent);
    this.activePanel = name;
    this.sidebar.dataset.activePanel = name;
    document.querySelectorAll('.sidebar-icon').forEach((btn) => {
      const isActive = btn.dataset.panel === name;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
  }

  collapse() {
    this.sidebar.classList.add('collapsed');
    this.activePanel = null;
    delete this.sidebar.dataset.activePanel;
    document.querySelectorAll('.sidebar-icon').forEach((btn) => {
      btn.classList.remove('active');
      btn.setAttribute('aria-pressed', 'false');
    });
  }
}

module.exports = { SidebarManager };
