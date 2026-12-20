const labels: Record<string, string> = {
  pending_manual: "待人工处理",
  processing: "处理中",
  failed: "处理失败",
  refunded: "已退款",
  rejected: "不予退款",
};

export function refundStatusLabel(item: {
  status: string;
  requested_refund_cents: string;
  successful_refund_cents: string;
}): string {
  if (item.status === "refunded") {
    try {
      if (
        !/^[0-9]+$/.test(item.requested_refund_cents) ||
        !/^[0-9]+$/.test(item.successful_refund_cents)
      )
        return "退款金额待核对";
      const requested = BigInt(item.requested_refund_cents);
      const successful = BigInt(item.successful_refund_cents);
      if (requested <= 0n || successful <= 0n || successful > requested) return "退款金额待核对";
      if (successful > 0n && successful < requested) return "已部分退款";
    } catch {
      return "退款金额待核对";
    }
  }
  return labels[item.status] || "状态待核对";
}
