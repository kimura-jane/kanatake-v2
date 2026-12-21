(async function initAppIconSettings() {
  const section = document.getElementById('app-icon-settings');
  const plugin = window.Capacitor?.Plugins?.KanatakeAppIcon;
  if (!section || !plugin) return;

  let current;
  try {
    current = await plugin.getIcon();
  } catch {
    return;
  }
  if (!current.supported) return;

  const grid = section.querySelector('.app-icon-grid');
  const status = section.querySelector('[role="status"]');
  const buttons = Array.from(grid.querySelectorAll('button'));
  let changing = false;

  function selectIcon(name) {
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(button.dataset.appIcon === name));
    }
  }

  for (const button of buttons) {
    button.addEventListener('click', async () => {
      const name = button.dataset.appIcon;
      if (changing || button.getAttribute('aria-pressed') === 'true') return;

      changing = true;
      grid.setAttribute('aria-busy', 'true');
      status.hidden = true;
      try {
        const result = await plugin.setIcon({ name });
        selectIcon(result.name);
      } catch {
        status.hidden = false;
        status.textContent = 'アイコンを変更できませんでした。もう一度お試しください。（ICON-01）';
      } finally {
        changing = false;
        grid.removeAttribute('aria-busy');
      }
    });
  }

  selectIcon(current.name);
  section.hidden = false;
})();
