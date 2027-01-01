import { useEffect } from "react";
import type { CalendarEventItem, TaskItem, UISettings } from "../types";

const FIRED_KEY = "cadence_web_notified_v1";

function loadFired(): Record<string, number> {
  try {
    const raw = localStorage.getItem(FIRED_KEY);
    return raw ? (JSON.parse(raw) as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function saveFired(map: Record<string, number>) {
  try {
    const cutoff = Date.now() - 48 * 60 * 60 * 1000;
    const pruned: Record<string, number> = {};
    for (const [k, ts] of Object.entries(map)) {
      if (ts >= cutoff) pruned[k] = ts;
    }
    localStorage.setItem(FIRED_KEY, JSON.stringify(pruned));
  } catch {
    // ignore storage quota errors
  }
}

function formatLead(mins: number): string {
  if (mins <= 0) return "Starting now";
  if (mins % 1440 === 0) return `In ${mins / 1440} day${mins === 1440 ? "" : "s"}`;
  if (mins % 60 === 0) return `In ${mins / 60} hr`;
  return `In ${mins} min`;
}

export function canUseWebNotifications(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

export function useWebNotifications(
  enabled: boolean,
  settings: UISettings,
  events: CalendarEventItem[],
  tasks: TaskItem[],
) {
  useEffect(() => {
    if (!enabled || !settings.web_notifications_enabled || !canUseWebNotifications()) return;
    if (Notification.permission !== "granted") return;

    const tick = () => {
      if (Notification.permission !== "granted") return;
      const now = Date.now();
      const windowMs = 90 * 1000;
      const fired = loadFired();
      let dirty = false;

      const defaultLead = settings.default_event_lead_minutes ?? 15;
      for (const ev of events) {
        if (ev.all_day) continue;
        const startMs = Date.parse(ev.start);
        if (Number.isNaN(startMs)) continue;
        const offsets =
          ev.reminder_minutes && ev.reminder_minutes.length > 0
            ? ev.reminder_minutes
            : [defaultLead];
        for (const leadMin of offsets) {
          const triggerMs = startMs - leadMin * 60_000;
          if (triggerMs <= now && now - triggerMs <= windowMs) {
            const key = `ev:${ev.uid}:${ev.start}:${leadMin}`;
            if (!fired[key]) {
              fired[key] = now;
              dirty = true;
              try {
                new Notification(ev.title, {
                  body: ev.location ? `${formatLead(leadMin)} · ${ev.location}` : formatLead(leadMin),
                  tag: key,
                });
              } catch {
                // ignore notification errors in restricted contexts
              }
            }
          }
        }
      }

      for (const t of tasks) {
        if (t.done || !t.reminders || t.reminders.length === 0) continue;
        for (const rem of t.reminders) {
          let triggerMs = NaN;
          if (rem.relative_to === "due_date" && t.due_date) {
            const dueMs = Date.parse(
              t.due_date.length === 10 ? `${t.due_date}T09:00:00` : t.due_date,
            );
            if (!Number.isNaN(dueMs)) triggerMs = dueMs + (rem.relative_period || 0) * 1000;
          } else if (rem.reminder) {
            triggerMs = Date.parse(rem.reminder);
          }
          if (Number.isNaN(triggerMs)) continue;
          if (triggerMs <= now && now - triggerMs <= windowMs) {
            const key = `task:${t.id}:${Math.round(triggerMs / 60_000)}`;
            if (!fired[key]) {
              fired[key] = now;
              dirty = true;
              try {
                new Notification(`Task: ${t.title}`, {
                  body: t.due_date ? `Due ${t.due_date.slice(0, 10)}` : "Reminder",
                  tag: key,
                });
              } catch {
                // ignore notification errors
              }
            }
          }
        }
      }

      if (dirty) saveFired(fired);
    };

    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, [enabled, settings.web_notifications_enabled, settings.default_event_lead_minutes, events, tasks]);
}
