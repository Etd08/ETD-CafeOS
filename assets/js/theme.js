// Runs in <head> so the page never flashes the wrong theme. The choice is remembered on this device.
(() => {
  const root = document.documentElement;
  const sun = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5"/></svg>';
  const moon = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/></svg>';
  let theme = "dark";
  try { if (localStorage.getItem("theme") === "light") theme = "light"; } catch {}
  root.dataset.theme = theme;
  addEventListener("DOMContentLoaded", () => {
    const button = document.createElement("button");
    button.type = "button"; button.className = "theme";
    const draw = () => {
      const light = root.dataset.theme === "light";
      button.innerHTML = light ? moon : sun;
      button.setAttribute("aria-label", light ? "Switch to dark theme" : "Switch to light theme");
    };
    button.onclick = () => {
      root.dataset.theme = root.dataset.theme === "light" ? "dark" : "light";
      try { localStorage.setItem("theme", root.dataset.theme); } catch {}
      draw();
    };
    draw();
    document.querySelector("main").prepend(button);
  });
})();
