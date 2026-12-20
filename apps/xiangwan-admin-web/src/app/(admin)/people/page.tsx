"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button } from "tdesign-react";
import { AdminDialog } from "@/components/admin-dialog";
import { ConsumerUserSearch } from "@/components/consumer-user-search";
import { PeopleProfileManagement } from "@/components/people-profile-management";
import { editorLeaveReason } from "@/components/use-editor-leave-guard";

type PeopleTab = "users" | "profiles";

const tabs: { value: PeopleTab; label: string }[] = [
  { value: "users", label: "用户管理" },
  { value: "profiles", label: "公开人物与权益角色" },
];

export default function PeoplePage() {
  const [tab, setTab] = useState<PeopleTab>("users");
  const [confirmation, setConfirmation] = useState<{ next: PeopleTab; reason: "dirty" | "pending" } | null>(null);
  const [switchBlocked, setSwitchBlocked] = useState(false);
  const router = useRouter();

  function requestTab(next: PeopleTab) {
    if (next === tab) return;
    const reason = editorLeaveReason();
    setSwitchBlocked(reason === "busy");
    if (reason === "busy") {
      setConfirmation(null);
    } else if (reason) {
      setConfirmation({ next, reason });
    } else {
      setTab(next);
    }
  }

  function confirmTab() {
    if (!confirmation) return;
    const reason = editorLeaveReason();
    if (reason === "busy" || (reason === "pending" && confirmation.reason === "dirty")) {
      requestTab(confirmation.next);
      return;
    }
    setTab(confirmation.next);
    setConfirmation(null);
  }

  return (
    <div className="page-content">
      <nav className="people-tabs" aria-label="用户管理视图">
        {tabs.map(({ value, label }) => (
          <Button key={value} tag="button" type="button"
            theme={tab === value ? "primary" : "default"}
            variant={tab === value ? "base" : "outline"}
            aria-current={tab === value ? "page" : undefined}
            onClick={() => requestTab(value)}>
            {label}
          </Button>
        ))}
      </nav>
      {switchBlocked && <div className="people-tab-feedback" role="status">
        <Alert theme="warning" message="当前操作仍在处理中，请稍后切换分区。" />
      </div>}
      {tab === "profiles" ? (
        <PeopleProfileManagement />
      ) : (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>用户管理</h2>
              <p>用户完善资料或首次报名后自动进入；后续报名只增加活动记录。</p>
            </div>
          </div>
          <ConsumerUserSearch
            includeActivitySummary
            actionLabel="查看活动记录"
            onSelect={(user) => router.push(`/people/${user.id}`)}
          />
        </section>
      )}
      {confirmation && (
        <AdminDialog
          title={confirmation.reason === "pending" ? "原操作待核对" : "放弃未保存的修改？"}
          onClose={() => setConfirmation(null)}
        >
          <p>{confirmation.reason === "pending"
            ? "原请求已保留。可返回「公开人物与权益角色」继续核对，切换时会清空未保存的输入。"
            : "切换分区会清空本次编辑。"}</p>
          <div className="admin-dialog-actions people-switch-actions">
            <Button tag="button" type="button" variant="outline" onClick={() => setConfirmation(null)}>
              {confirmation.reason === "pending" ? "继续核对" : "继续编辑"}
            </Button>
            <Button tag="button" type="button" theme={confirmation.reason === "pending" ? "primary" : "danger"}
              onClick={confirmTab}>
              {confirmation.reason === "pending" ? "保留原请求并切换" : "放弃修改并切换"}
            </Button>
          </div>
        </AdminDialog>
      )}
    </div>
  );
}
