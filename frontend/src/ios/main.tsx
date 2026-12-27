import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "../styles/tokens.css";
import "../styles/refined-desk.css";
import "../styles/mobile.css";
import "./ios.css";
import { IosApp } from "./IosApp";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <IosApp />
  </StrictMode>,
);
