// Runs before first paint so the saved theme never flashes. External because the CSP forbids inline scripts.
(function () {
  var theme = null;
  try {
    theme = localStorage.getItem("omop.theme");
  } catch (_) {
    theme = null;
  }
  if (theme !== "light" && theme !== "dark") {
    theme = window.matchMedia && matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  document.documentElement.dataset.theme = theme;
})();
