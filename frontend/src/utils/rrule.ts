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
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
