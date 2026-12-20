"use client";

import { Alert, Button } from "tdesign-react";

type Recovery = { ready: boolean; error: string; canRetry: boolean; retry: () => void };

export function OwnedRecoveryStatus({ recovery }: { recovery: Recovery }) {
  if (recovery.ready) return null;
  return (
    <div role={recovery.error ? "alert" : "status"} style={{ display: "grid", gap: 8 }}>
      <Alert
        theme={recovery.error ? "warning" : "info"}
        message={recovery.error || "正在核对操作账号…"}
      />
      {(recovery.canRetry || recovery.error) && (
        <div>
          <Button
            tag="button"
            type="button"
            variant="outline"
            onClick={recovery.canRetry ? recovery.retry : () => window.location.reload()}
          >
            {recovery.canRetry ? "重新核对账号" : "重新载入"}
          </Button>
        </div>
      )}
    </div>
  );
}
