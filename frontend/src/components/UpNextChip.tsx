import { useEffect, useMemo, useState } from "react";
import { Clock } from "lucide-react";
import type { CalendarEventItem } from "../types";

interface UpNextChipProps {
  events: CalendarEventItem[];
  onSelectEvent: (ev: CalendarEventItem) => void;
}

function formatDuration(ms: number): string {
  const totalMin = Math.max(1, Math.round(ms / 60000));
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

export function UpNextChip({ events, onSelectEvent }: UpNextChipProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const focus = useMemo(() => {
    const timed = events
      .filter((e) => !e.all_day)
      .map((ev) => ({
        ev,
        startMs: new Date(ev.start).getTime(),
        endMs: new Date(ev.end).getTime(),
      }))
      .filter((x) => !Number.isNaN(x.startMs) && !Number.isNaN(x.endMs))
      .sort((a, b) => a.startMs - b.startMs);

    const active = timed.find((x) => x.startMs <= nowMs && x.endMs > nowMs);
    if (active) {
      return { kind: "now" as const, ev: active.ev, deltaMs: active.endMs - nowMs };
    }
    const next = timed.find((x) => x.startMs > nowMs && x.startMs - nowMs <= 24 * 60 * 60 * 1000);
    if (next) {
      return { kind: "next" as const, ev: next.ev, deltaMs: next.startMs - nowMs };
    }
    return null;
  }, [events, nowMs]);

  if (!focus) return null;

  const isSoon = focus.kind === "next" && focus.deltaMs <= 15 * 60 * 1000;
  const label =
    focus.kind === "now"
      ? `${formatDuration(focus.deltaMs)} left`
      : `in ${formatDuration(focus.deltaMs)}`;

  return (
    <button
      type="button"
      className={`up-next-chip hide-mobile ${focus.kind === "now" ? "is-now" : isSoon ? "is-soon" : ""}`}
      onClick={() => onSelectEvent(focus.ev)}
      title={focus.kind === "now" ? `In progress: ${focus.ev.title}` : `Up next: ${focus.ev.title}`}
    >
      {focus.kind === "now" ? (
        <span className="up-next-dot" />
      ) : (
        <Clock size={12} style={{ opacity: 0.75, flexShrink: 0 }} />
      )}
      <span className="up-next-prefix">{focus.kind === "now" ? "Now" : "Next"}</span>
      <span className="up-next-title">{focus.ev.title}</span>
      <span className="up-next-time tabular">{label}</span>
    </button>
  );
}
