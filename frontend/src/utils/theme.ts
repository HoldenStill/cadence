import type { ThemePreset, UISettings } from "../types";

function hexToRgb(hex: string): [number, number, number] | null {
  const cleaned = hex.trim().replace(/^#/, "");
  if (!/^[0-9A-Fa-f]{6}$/.test(cleaned)) return null;
  return [
    parseInt(cleaned.slice(0, 2), 16),
    parseInt(cleaned.slice(2, 4), 16),
    parseInt(cleaned.slice(4, 6), 16),
  ];
}

function getReadableOnAccent(hex: string): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return "#ffffff";
  const toLinear = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const lum = 0.2126 * toLinear(rgb[0]) + 0.7152 * toLinear(rgb[1]) + 0.0722 * toLinear(rgb[2]);
  return lum > 0.5 ? "#0f172a" : "#ffffff";
}

export function applyThemeSettings(
  settings: Pick<UISettings, "theme" | "theme_preset" | "custom_accent" | "motion_mode"> & {
    ui_density?: "comfortable" | "compact";
  },
): void {
  const root = document.documentElement;
  const preset: ThemePreset = settings.theme_preset || "slate";
  root.dataset.theme = settings.theme;
  root.dataset.preset = preset;
  root.dataset.motion = settings.motion_mode || "system";
  root.dataset.density = settings.ui_density || "comfortable";

  const accent = (settings.custom_accent || "").trim();
  if (hexToRgb(accent)) {
    root.style.setProperty("--accent-primary", accent);
    root.style.setProperty(
      "--accent-primary-hover",
      `color-mix(in srgb, ${accent} 85%, ${settings.theme === "dark" ? "#000000" : "#111827"})`,
    );
    root.style.setProperty("--accent-contrast", getReadableOnAccent(accent));
  } else {
    root.style.removeProperty("--accent-primary");
    root.style.removeProperty("--accent-primary-hover");
    root.style.removeProperty("--accent-contrast");
  }

  try {
    localStorage.setItem("cadence_theme", settings.theme);
    localStorage.setItem("cadence_preset", preset);
  } catch {
    // ignore storage errors
  }

  // Keep iOS Safari status bar & browser chrome synced with active theme/preset
  try {
    requestAnimationFrame(() => {
      const bg = getComputedStyle(root).getPropertyValue("--bg-canvas").trim();
      if (!bg) return;
      let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
      if (!meta) {
        meta = document.createElement("meta");
        meta.name = "theme-color";
        document.head.appendChild(meta);
      }
      meta.content = bg;
    });
  } catch {
    // ignore DOM errors
  }
}
