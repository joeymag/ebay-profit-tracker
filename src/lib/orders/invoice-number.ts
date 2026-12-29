export function createManualInvoiceNumber(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const seq = String(date.getHours() * 100 + date.getMinutes()).padStart(4, "0");
  return `INV-${y}${m}${d}-${seq}`;
}
