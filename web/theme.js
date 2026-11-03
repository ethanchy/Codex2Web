(() => {
  const root = document.documentElement;
  const key = 'codex2web.appearance';
  const modes = ['light', 'dark', 'system'];
  const colors = [
    { id: 'red', name: '红色', hue: 5, saturation: 62 },
    { id: 'orange', name: '橙色', hue: 25, saturation: 70 },
    { id: 'yellow', name: '黄色', hue: 45, saturation: 75 },
    { id: 'lime', name: '黄绿色', hue: 85, saturation: 48 },
    { id: 'green', name: '绿色', hue: 145, saturation: 35 },
    { id: 'teal', name: '青绿色', hue: 172, saturation: 48 },
    { id: 'cyan', name: '青色', hue: 192, saturation: 55 },
    { id: 'blue', name: '蓝色', hue: 215, saturation: 65 },
    { id: 'indigo', name: '靛蓝色', hue: 240, saturation: 52 },
    { id: 'purple', name: '紫色', hue: 272, saturation: 52 },
    { id: 'pink', name: '粉色', hue: 322, saturation: 52 },
    { id: 'rose', name: '玫红色', hue: 344, saturation: 58 },
    { id: 'brown', name: '棕色', hue: 26, saturation: 32 },
    { id: 'gray', name: '灰色', hue: 215, saturation: 5 },
  ];
  let saved;
  try { saved = JSON.parse(localStorage.getItem(key)); } catch { /* Browser storage can be unavailable. */ }
  let mode = modes.includes(saved?.mode) ? saved.mode : 'system';
  let color = colors.find(item => item.id === saved?.color) || colors.find(item => item.id === 'green');
  const system = matchMedia('(prefers-color-scheme: dark)');
  function apply() {
    const dark = mode === 'dark' || mode === 'system' && system.matches;
    root.dataset.theme = dark ? 'dark' : 'light'; root.dataset.color = color.id;
    root.style.colorScheme = dark ? 'dark' : 'light';
    const h = color.hue, s = color.saturation;
    const values = dark ? {
      '--page': `hsl(${h} 15% 10%)`, '--text': `hsl(${h} 18% 91%)`,
      '--panel': `hsl(${h} 16% 14%)`, '--soft': `hsl(${h} 17% 17%)`, '--border': `hsl(${h} 13% 28%)`,
      '--muted': `hsl(${h} 14% 76%)`, '--hint': `hsl(${h} 12% 70%)`,
      '--accent': `hsl(${h} ${s}% 75%)`, '--primary-bg': `hsl(${h} ${s}% 70%)`, '--primary-text': `hsl(${h} 25% 12%)`,
      '--focus': `hsl(${h} ${s}% 70%)`, '--badge-bg': `hsl(${h} 25% 22%)`, '--badge-text': `hsl(${h} ${s}% 80%)`,
      '--danger': '#ffc1ab', '--danger-bg': '#442d25', '--danger-border': '#855441',
    } : {
      '--page': `hsl(${h} 18% 96%)`, '--text': `hsl(${h} 23% 18%)`,
      '--panel': '#fff', '--soft': `hsl(${h} 22% 97%)`, '--border': `hsl(${h} 17% 85%)`,
      '--muted': `hsl(${h} 14% 38%)`, '--hint': `hsl(${h} 12% 42%)`,
      '--accent': `hsl(${h} ${s}% 30%)`, '--primary-bg': `hsl(${h} ${s}% 30%)`, '--primary-text': '#fff',
      '--focus': `hsl(${h} ${s}% 44%)`, '--badge-bg': `hsl(${h} 35% 92%)`, '--badge-text': `hsl(${h} ${s}% 26%)`,
      '--danger': '#963b27', '--danger-bg': '#fff1ea', '--danger-border': '#dfb7a8',
    };
    values['--terminal-accent'] = `hsl(${h} ${s}% 75%)`;
    for (const [name, value] of Object.entries(values)) root.style.setProperty(name, value);
    document.querySelectorAll('[data-theme-mode]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.themeMode === mode)));
    document.querySelectorAll('[data-theme-color]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.themeColor === color.id)));
    const current = document.getElementById('theme-current');
    if (current) current.textContent = color.name;
  }
  function choose(nextMode, nextColor = color.id) {
    if (!modes.includes(nextMode) || !colors.some(item => item.id === nextColor)) return;
    mode = nextMode; color = colors.find(item => item.id === nextColor);
    try { localStorage.setItem(key, JSON.stringify({ mode, color: color.id })); } catch { /* Keep the selection for this page. */ }
    apply();
  }
  window.__C2W_THEME__ = { colors, choose, get preference() { return { mode, color: color.id }; } };
  apply();
  system.addEventListener('change', () => { if (mode === 'system') apply(); });
  window.addEventListener('storage', event => {
    if (event.key !== key) return;
    try {
      const value = JSON.parse(event.newValue);
      mode = modes.includes(value?.mode) ? value.mode : 'system';
      color = colors.find(item => item.id === value?.color) || colors.find(item => item.id === 'green');
      apply();
    } catch { /* Ignore an invalid value from another page. */ }
  });
  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-theme-mode]').forEach(button => { button.onclick = () => choose(button.dataset.themeMode); });
    const palette = document.getElementById('theme-palette');
    const menu = document.getElementById('theme-colors');
    const placeMenu = () => {
      if (!menu?.open) return;
      const popover = menu.querySelector('.color-popover');
      const anchor = menu.getBoundingClientRect(), bounds = popover.getBoundingClientRect();
      const top = Math.max(12, Math.min(anchor.bottom + 8, innerHeight - bounds.height - 12));
      const left = Math.max(12, Math.min(anchor.right - bounds.width, innerWidth - bounds.width - 12));
      popover.style.setProperty('--menu-top', `${top}px`);
      popover.style.setProperty('--menu-left', `${left}px`);
    };
    menu?.addEventListener('toggle', placeMenu);
    window.addEventListener('resize', placeMenu);
    if (palette) for (const item of colors) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'color-option';
      button.dataset.themeColor = item.id; button.title = `${item.name}（浅色 / 深色）`;
      const swatch = document.createElement('i'); swatch.className = 'color-swatch';
      swatch.style.background = `linear-gradient(135deg,hsl(${item.hue} ${item.saturation}% 82%) 50%,hsl(${item.hue} ${item.saturation}% 30%) 50%)`;
      const label = document.createElement('span'); label.textContent = item.name;
      button.append(swatch, label); button.onclick = () => { choose(mode, item.id); menu.open = false; };
      palette.append(button);
    }
    document.addEventListener('click', event => { if (menu?.open && !menu.contains(event.target)) menu.open = false; });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && menu) menu.open = false; });
    apply();
  }, { once: true });
})();
