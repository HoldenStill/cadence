export function isPointInDeleteZone(clientX: number, clientY: number): boolean {
  const el = document.getElementById("cadence-drag-delete-zone");
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return (
    clientX >= r.left - 12 &&
    clientX <= r.right + 12 &&
    clientY >= r.top - 12 &&
    clientY <= r.bottom + 12
  );
}
