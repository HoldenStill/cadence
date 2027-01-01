const DAY_LABELS: Record<string, string> = {
  MO: "Mon",
  TU: "Tue",
  WE: "Wed",
  TH: "Thu",
  FR: "Fri",
  SA: "Sat",
  SU: "Sun",
};

export function describeRrule(rrule: string | null | undefined): string {
  if (!rrule) return "Does not repeat";
  const parts = Object.fromEntries(
    rrule
      .replace(/^RRULE:/i, "")
      .split(";")
      .filter(Boolean)
      .map((kv) => {
        const [k, v] = kv.split("=");
        return [k.toUpperCase(), v || ""];
      }),
  );

  const freq = parts.FREQ || "WEEKLY";
  const interval = Number(parts.INTERVAL || 1);
  const unitMap: Record<string, [string, string]> = {
    DAILY: ["day", "days"],
    WEEKLY: ["week", "weeks"],
    MONTHLY: ["month", "months"],
    YEARLY: ["year", "years"],
  };
  const [sing, plur] = unitMap[freq] || ["period", "periods"];
  let text = interval === 1 ? `Every ${sing}` : `Every ${interval} ${plur}`;

  if (freq === "WEEKLY" && parts.BYDAY) {
    const names = parts.BYDAY.split(",")
      .map((d) => DAY_LABELS[d.toUpperCase()] || d)
      .join(", ");
    text += ` on ${names}`;
  }
  if (parts.COUNT) {
    text += `, ${parts.COUNT} times`;
  } else if (parts.UNTIL) {
    const u = parts.UNTIL;
    if (u.length >= 8) {
      text += ` until ${u.slice(0, 4)}-${u.slice(4, 6)}-${u.slice(6, 8)}`;
    }
  }
  return text;
}

export function formatTimeLabel(iso: string, clockFormat: "12h" | "24h"): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], {
    hour: clockFormat === "12h" ? "numeric" : "2-digit",
    minute: "2-digit",
    hour12: clockFormat === "12h",
  });
}

export function toLocalDateTimeInput(iso: string): string {
  const raw = iso.trim();
  // Avoid UTC-midnight parsing shifting date-only YYYY-MM-DD strings back 1 day west of UTC
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return `${raw}T09:00`;
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatEstimate(minutes: number | null | undefined): string {
  if (!minutes || minutes <= 0) return "";
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

export function minutesToDuration(minutes: number | null | undefined): string {
  const total = minutes && minutes > 0 ? minutes : 60;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export const TASK_REPEAT_PRESETS = [
  { label: "Does not repeat", seconds: 0, mode: 0 },
  { label: "Daily", seconds: 86400, mode: 0 },
  { label: "Weekly", seconds: 604800, mode: 0 },
  { label: "Every 2 weeks", seconds: 1209600, mode: 0 },
  { label: "Monthly", seconds: 0, mode: 1 },
  { label: "Yearly", seconds: 31536000, mode: 0 },
] as const;

export function describeTaskRepeat(seconds: number, mode: number): string {
  if (mode === 1) return "Monthly";
  if (!seconds) return "";
  if (seconds === 86400) return "Daily";
  if (seconds === 604800) return "Weekly";
  if (seconds === 1209600) return "Biweekly";
  if (seconds === 31536000) return "Yearly";
  const days = Math.round(seconds / 86400);
  return days > 0 ? `Every ${days}d` : `Every ${seconds}s`;
}
