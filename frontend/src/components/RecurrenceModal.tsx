import { useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { useModalA11y } from "../utils/modalA11y";
import { describeRrule } from "../utils/rrule";

interface RecurrenceModalProps {
  initialRrule: string | null;
  onSave: (rrule: string | null) => void;
  onClose: () => void;
}

const WEEKDAYS = [
  { code: "SU", label: "Sun" },
  { code: "MO", label: "Mon" },
  { code: "TU", label: "Tue" },
  { code: "WE", label: "Wed" },
  { code: "TH", label: "Thu" },
  { code: "FR", label: "Fri" },
  { code: "SA", label: "Sat" },
];

export function RecurrenceModal({ initialRrule, onSave, onClose }: RecurrenceModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  useModalA11y(true, modalRef, onClose);
  const parsed = useMemo(() => {
    const map: Record<string, string> = {};
    if (initialRrule) {
      for (const kv of initialRrule.replace(/^RRULE:/i, "").split(";")) {
        const [k, v] = kv.split("=");
        if (k && v) map[k.toUpperCase()] = v;
      }
    }
    return map;
  }, [initialRrule]);

  const [enabled, setEnabled] = useState(Boolean(initialRrule));
  const [freq, setFreq] = useState(parsed.FREQ || "WEEKLY");
  const [interval, setInterval] = useState(Number(parsed.INTERVAL || 1));
  const [days, setDays] = useState<string[]>(
    parsed.BYDAY ? parsed.BYDAY.split(",").map((d) => d.toUpperCase()) : ["MO", "WE", "FR"],
  );
  const [endMode, setEndMode] = useState<"never" | "count" | "until">(
    parsed.COUNT ? "count" : parsed.UNTIL ? "until" : "never",
  );
  const [count, setCount] = useState(Number(parsed.COUNT || 10));
  const [until, setUntil] = useState(
    parsed.UNTIL && parsed.UNTIL.length >= 8
      ? `${parsed.UNTIL.slice(0, 4)}-${parsed.UNTIL.slice(4, 6)}-${parsed.UNTIL.slice(6, 8)}`
      : "",
  );

  const builtRrule = useMemo(() => {
    if (!enabled) return null;
    const parts = [`FREQ=${freq}`];
    if (interval > 1) parts.push(`INTERVAL=${interval}`);
    if (freq === "WEEKLY" && days.length > 0) parts.push(`BYDAY=${days.join(",")}`);
    if (endMode === "count" && count > 0) parts.push(`COUNT=${count}`);
    if (endMode === "until" && until) {
      parts.push(`UNTIL=${until.replace(/-/g, "")}T235959Z`);
    }
    return parts.join(";");
  }, [enabled, freq, interval, days, endMode, count, until]);

  function toggleDay(code: string) {
    setDays((prev) =>
      prev.includes(code) ? prev.filter((d) => d !== code) : [...prev, code],
    );
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={modalRef}
        className="modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Recurrence rule"
      >
        <div className="modal-header">
          <span>Repeat schedule</span>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            <span>Repeat this event</span>
          </label>

          {enabled && (
            <>
              <div className="field-row">
                <label className="field">
                  <span className="field-label">Frequency</span>
                  <select
                    className="select-compact"
                    value={freq}
                    onChange={(e) => setFreq(e.target.value)}
                  >
                    <option value="DAILY">Daily</option>
                    <option value="WEEKLY">Weekly</option>
                    <option value="MONTHLY">Monthly</option>
                    <option value="YEARLY">Yearly</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Every</span>
                  <input
                    type="number"
                    min={1}
                    max={99}
                    className="input"
                    value={interval}
                    onChange={(e) => setInterval(Math.max(1, Number(e.target.value) || 1))}
                  />
                </label>
              </div>

              {freq === "WEEKLY" && (
                <div className="field">
                  <span className="field-label">On days</span>
                  <div className="day-pills">
                    {WEEKDAYS.map((d) => (
                      <button
                        key={d.code}
                        type="button"
                        className={`day-pill ${days.includes(d.code) ? "active" : ""}`}
                        onClick={() => toggleDay(d.code)}
                      >
                        {d.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="field">
                <span className="field-label">Ends</span>
                <div className="field-row">
                  <select
                    className="select-compact"
                    value={endMode}
                    onChange={(e) => setEndMode(e.target.value as "never" | "count" | "until")}
                  >
                    <option value="never">Never</option>
                    <option value="count">After occurrences</option>
                    <option value="until">On date</option>
                  </select>
                  {endMode === "count" && (
                    <input
                      type="number"
                      min={1}
                      max={999}
                      className="input"
                      value={count}
                      onChange={(e) => setCount(Math.max(1, Number(e.target.value) || 1))}
                    />
                  )}
                  {endMode === "until" && (
                    <input
                      type="date"
                      className="input"
                      value={until}
                      onChange={(e) => setUntil(e.target.value)}
                    />
                  )}
                </div>
              </div>
            </>
          )}

          <div className="preview-box">{describeRrule(builtRrule)}</div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              onSave(builtRrule);
              onClose();
            }}
          >
            Apply repeat
          </button>
        </div>
      </div>
    </div>
  );
}
