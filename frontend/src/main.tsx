import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "./styles/tokens.css";
import "./styles/refined-desk.css";
import "./styles/mobile.css";
import { App } from "./App";
import { isTauriRuntime } from "./desktop/bridge";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if (
  typeof window !== "undefined" &&
  "serviceWorker" in navigator &&
  !isTauriRuntime() &&
  import.meta.env.PROD
) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // ignore SW registration failure in unsupported/insecure contexts
    });
  });
}
