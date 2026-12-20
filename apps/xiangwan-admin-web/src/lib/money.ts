export function formatCentsAsYuan(cents: string): string {
  if (!/^\d+$/.test(cents)) return "金额待核对";
  const amount = BigInt(cents);
  return `¥${amount / 100n}.${String(amount % 100n).padStart(2, "0")}`;
}

export function yuanToCents(value: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const cents = BigInt(match[1]) * 100n + BigInt((match[2] || "").padEnd(2, "0"));
  return cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : null;
}

export function centsToYuan(cents: number): string {
  return Number.isSafeInteger(cents) && cents >= 0 ? formatCentsAsYuan(String(cents)).slice(1) : "";
}
