/**
 * Lightweight, offline natural-language parser for Quick Add.
 * Extracts dates, times/ranges, durations (~30m/~1h), priorities (!high),
 * project/calendar tags (#name), and star markers (* / !star).
 */

export interface ParsedQuickAddChip {
  key: "date" | "time" | "duration" | "priority" | "target" | "label" | "favorite";
  label: string;
}

export interface ParsedQuickAddResult {
  cleanTitle: string;
  dueDate?: string; // YYYY-MM-DD
  startLocal?: string; // YYYY-MM-DDTHH:mm
  endLocal?: string; // YYYY-MM-DDTHH:mm
  durationMinutes?: number;
  priority?: number;
  projectId?: number;
  calendarId?: string;
  labelIds?: number[];
  isFavorite?: boolean;
  chips: ParsedQuickAddChip[];
}

const WEEKDAYS: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const PRIORITY_MAP: Record<string, { value: number; label: string }> = {
  low: { value: 1, label: "Low" },
  "1": { value: 1, label: "Low" },
  med: { value: 2, label: "Medium" },
  medium: { value: 2, label: "Medium" },
  "2": { value: 2, label: "Medium" },
  high: { value: 3, label: "High" },
  "3": { value: 3, label: "High" },
  urgent: { value: 4, label: "Urgent" },
  crit: { value: 4, label: "Urgent" },
  critical: { value: 4, label: "Urgent" },
  "4": { value: 4, label: "Urgent" },
};

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function toYmd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function toLocalInput(d: Date): string {
  return `${toYmd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function parseClock(raw: string): { hour: number; minute: number } | null {
  const lower = raw.trim().toLowerCase();
  if (lower === "noon") return { hour: 12, minute: 0 };
  if (lower === "midnight") return { hour: 0, minute: 0 };
  const m = lower.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const meridiem = m[3];
  if (minute > 59 || hour > 23) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === "am") hour = hour === 12 ? 0 : hour;
    else hour = hour === 12 ? 12 : hour + 12;
  }
  return { hour, minute };
}

function formatClock(hour: number, minute: number): string {
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const ap = hour < 12 ? "AM" : "PM";
  return minute === 0 ? `${h12} ${ap}` : `${h12}:${pad(minute)} ${ap}`;
}

function formatDuration(mins: number): string {
  if (mins >= 60 && mins % 60 === 0) return `${mins / 60}h`;
  if (mins > 60) return `${Math.floor(mins / 60)}h ${mins % 60}m`;
  return `${mins}m`;
}

export function parseQuickAdd(
  input: string,
  kind: "task" | "event",
  projects: { id: number; title: string }[],
  calendars: { id: string; name: string; read_only?: boolean }[],
  defaultEventDuration = 60,
  now: Date = new Date(),
  labels: { id: number; title: string }[] = [],
): ParsedQuickAddResult {
  let working = ` ${input} `;
  const chips: ParsedQuickAddChip[] = [];
  let dueDate: string | undefined;
  let dateObj: Date | undefined;
  let startClock: { hour: number; minute: number } | undefined;
  let endClock: { hour: number; minute: number } | undefined;
  let durationMinutes: number | undefined;
  let priority: number | undefined;
  let projectId: number | undefined;
  let calendarId: string | undefined;
  const labelIds: number[] = [];
  let isFavorite: boolean | undefined;

  const stripMatch = (re: RegExp, onMatch: (m: RegExpMatchArray) => boolean) => {
    const match = working.match(re);
    if (match && onMatch(match)) {
      working = working.replace(match[0], " ");
      return true;
    }
    return false;
  };

  // 1. Star / favorite token (* or !star)
  stripMatch(/(?:^|\s)(!star|\*)(?=\s|$)/i, () => {
    isFavorite = true;
    chips.push({ key: "favorite", label: "Starred" });
    return true;
  });

  // 2. Priority (!high, !urgent, !2, etc.)
  stripMatch(/(?:^|\s)!([a-z0-9]+)(?=\s|$)/i, (m) => {
    const hit = PRIORITY_MAP[m[1].toLowerCase()];
    if (!hit) return false;
    priority = hit.value;
    chips.push({ key: "priority", label: hit.label });
    return true;
  });

  // 3. Duration (~30m, ~1h, ~1.5h, ~90m)
  stripMatch(/(?:^|\s)~(\d+(?:\.\d+)?)(h|hr|hrs|m|min|mins)(?=\s|$)/i, (m) => {
    const num = Number(m[1]);
    if (!Number.isFinite(num) || num <= 0) return false;
    const unit = m[2].toLowerCase();
    const mins = Math.round(unit.startsWith("h") ? num * 60 : num);
    if (mins < 5 || mins > 1440) return false;
    durationMinutes = mins;
    chips.push({ key: "duration", label: formatDuration(mins) });
    return true;
  });

  // 4. Project or calendar tag (#name or #"multi word")
  stripMatch(/(?:^|\s)#(?:"([^"]+)"|([A-Za-z0-9_-]+))(?=\s|$)/, (m) => {
    const rawTag = (m[1] || m[2]).trim().toLowerCase();
    if (!rawTag) return false;
    if (kind === "task") {
      const proj =
        projects.find((p) => p.title.toLowerCase() === rawTag) ||
        projects.find((p) => p.title.toLowerCase().startsWith(rawTag));
      if (!proj) return false;
      projectId = proj.id;
      chips.push({ key: "target", label: `#${proj.title}` });
      return true;
    }
    const writable = calendars.filter((c) => !c.read_only);
    const cal =
      writable.find((c) => c.name.toLowerCase() === rawTag) ||
      writable.find((c) => c.name.toLowerCase().startsWith(rawTag));
    if (!cal) return false;
    calendarId = cal.id;
    chips.push({ key: "target", label: `#${cal.name}` });
    return true;
  });

  // 4b. Task labels (@label or @"multi word") — supports multiple @tags
  if (kind === "task" && labels.length > 0) {
    let safety = 0;
    while (safety++ < 8) {
      const matched = stripMatch(/(?:^|\s)@(?:"([^"]+)"|([A-Za-z0-9_-]+))(?=\s|$)/, (m) => {
        const rawLbl = (m[1] || m[2]).trim().toLowerCase();
        if (!rawLbl) return false;
        const hit =
          labels.find((l) => l.title.toLowerCase() === rawLbl) ||
          labels.find((l) => l.title.toLowerCase().startsWith(rawLbl));
        if (!hit) return false;
        if (!labelIds.includes(hit.id)) {
          labelIds.push(hit.id);
          chips.push({ key: "label", label: `@${hit.title}` });
        }
        return true;
      });
      if (!matched) break;
    }
  }

  // 5. Dates: ISO, M/D(/YYYY), "in N days", today/tomorrow, weekdays
  if (
    !stripMatch(/(?:^|\s)(\d{4}-\d{2}-\d{2})(?=\s|$)/, (m) => {
      const [y, mo, d] = m[1].split("-").map(Number);
      const dt = new Date(y, mo - 1, d);
      if (Number.isNaN(dt.getTime())) return false;
      dateObj = dt;
      dueDate = m[1];
      chips.push({ key: "date", label: m[1] });
      return true;
    })
  ) {
    if (
      !stripMatch(/(?:^|\s)in\s+(\d{1,3})\s+days?(?=\s|$)/i, (m) => {
        const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() + Number(m[1]));
        dateObj = dt;
        dueDate = toYmd(dt);
        chips.push({ key: "date", label: `In ${m[1]}d` });
        return true;
      })
    ) {
      if (
        !stripMatch(/(?:^|\s)(today|tod|tomorrow|tom)(?=\s|$)/i, (m) => {
          const isTom = m[1].toLowerCase().startsWith("tom");
          const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (isTom ? 1 : 0));
          dateObj = dt;
          dueDate = toYmd(dt);
          chips.push({ key: "date", label: isTom ? "Tomorrow" : "Today" });
          return true;
        })
      ) {
        if (
          !stripMatch(
            /(?:^|\s)(next\s+)?(sunday|sun|monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat)(?=\s|$)/i,
            (m) => {
              const targetDow = WEEKDAYS[m[2].toLowerCase()];
              const curDow = now.getDay();
              let delta = (targetDow - curDow + 7) % 7;
              if (delta === 0 || m[1]) delta += 7;
              const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() + delta);
              dateObj = dt;
              dueDate = toYmd(dt);
              const pretty = dt.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
              chips.push({ key: "date", label: pretty });
              return true;
            },
          )
        ) {
          stripMatch(/(?:^|\s)(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?=\s|$)/, (m) => {
            const mo = Number(m[1]);
            const d = Number(m[2]);
            if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
            let yr = m[3] ? Number(m[3]) : now.getFullYear();
            if (yr < 100) yr += 2000;
            const dt = new Date(yr, mo - 1, d);
            if (!m[3] && dt < new Date(now.getFullYear(), now.getMonth(), now.getDate())) {
              dt.setFullYear(yr + 1);
            }
            dateObj = dt;
            dueDate = toYmd(dt);
            chips.push({
              key: "date",
              label: dt.toLocaleDateString([], { month: "short", day: "numeric" }),
            });
            return true;
          });
        }
      }
    }
  }

  // 6. Time range (e.g. 2pm-3:30pm, 14:00-15:00) or single time (e.g. 6pm, 18:30, noon)
  if (
    !stripMatch(
      /(?:^|\s)(?:at\s+)?(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*[-–]\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)(?=\s|$)/i,
      (m) => {
        const s = parseClock(m[1]);
        const e = parseClock(m[2]);
        if (!s || !e) return false;
        // Require at least one explicit meridiem or colon so plain "2-3" doesn't strip numbers from titles
        if (!/(am|pm|:)/i.test(m[1]) && !/(am|pm|:)/i.test(m[2])) return false;
        startClock = s;
        endClock = e;
        chips.push({
          key: "time",
          label: `${formatClock(s.hour, s.minute)} – ${formatClock(e.hour, e.minute)}`,
        });
        return true;
      },
    )
  ) {
    stripMatch(/(?:^|\s)(?:at\s+)?(noon|midnight|\d{1,2}:\d{2}\s*(?:am|pm)?|\d{1,2}\s*(?:am|pm))(?=\s|$)/i, (m) => {
      const c = parseClock(m[1]);
      if (!c) return false;
      startClock = c;
      chips.push({ key: "time", label: formatClock(c.hour, c.minute) });
      return true;
    });
  }

  let startLocal: string | undefined;
  let endLocal: string | undefined;
  if (dateObj || startClock) {
    const baseDate =
      dateObj ?? new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startDt = new Date(
      baseDate.getFullYear(),
      baseDate.getMonth(),
      baseDate.getDate(),
      startClock ? startClock.hour : 9,
      startClock ? startClock.minute : 0,
    );
    startLocal = toLocalInput(startDt);
    if (endClock) {
      const endDt = new Date(
        baseDate.getFullYear(),
        baseDate.getMonth(),
        baseDate.getDate(),
        endClock.hour,
        endClock.minute,
      );
      if (endDt <= startDt) endDt.setDate(endDt.getDate() + 1);
      endLocal = toLocalInput(endDt);
    } else {
      const dur = durationMinutes ?? defaultEventDuration;
      endLocal = toLocalInput(new Date(startDt.getTime() + dur * 60_000));
    }
  }

  const cleanTitle = working.replace(/\s+/g, " ").trim();
  return {
    cleanTitle,
    dueDate,
    startLocal,
    endLocal,
    durationMinutes,
    priority,
    projectId,
    calendarId,
    labelIds: labelIds.length > 0 ? labelIds : undefined,
    isFavorite,
    chips,
  };
}
