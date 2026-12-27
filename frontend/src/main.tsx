import { createRoot, hydrateRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";

if ("scrollRestoration" in window.history) {
  window.history.scrollRestoration = "manual";
}

// Proactively refresh any existing PWA Service Worker and clear stale non-precache runtime caches
if (typeof window !== "undefined" && "serviceWorker" in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController) return;
    try {
      const key = "sw_reloaded_for_update";
      if (!sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, "1");
        window.location.reload();
      }
    } catch {
      // Ignore storage access errors in restricted mobile webviews
    }
  });

  window.addEventListener("load", () => {
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => Promise.all(regs.map((reg) => reg.update())))
      .catch(() => {});

    if ("caches" in window) {
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter((k) => !k.startsWith("workbox-precache"))
              .map((k) => caches.delete(k))
          )
        )
        .catch(() => {});
    }
  });
}

const rootEl = document.getElementById("root")!;
const canHydrateHome =
  window.location.pathname === "/" && rootEl.hasChildNodes();

if (canHydrateHome) {
  hydrateRoot(rootEl, <App />);
} else {
  createRoot(rootEl).render(<App />);
}
