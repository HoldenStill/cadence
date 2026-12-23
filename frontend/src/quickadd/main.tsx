import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "../styles/tokens.css";
import { QuickAddPopup } from "../components/QuickAddPopup";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QuickAddPopup />
  </StrictMode>,
);
