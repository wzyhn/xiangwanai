"use client";
import { useState } from "react";
import { Avatar, Button, Tag } from "tdesign-react";
import { leaderRoleLabel, safeAvatarURL } from "@/lib/leaders";
import type { InstanceLeader } from "@/lib/types";
import { AdminDialog } from "./admin-dialog";

export function UserAvatar({ nickname, url, size = "44px" }: { nickname: string; url: string; size?: string }) {
  const safe = safeAvatarURL(url);
  return (
    <Avatar {...{ role: "img", "aria-label": `${nickname}头像` }} className="user-avatar"
      key={safe} size={size} image={safe || undefined} hideOnLoadFailed>
      {Array.from(nickname)[0] || "享"}
    </Avatar>
  );
}

export function LeaderPreview({ items }: { items: InstanceLeader[] }) {
  const [selected, setSelected] = useState<InstanceLeader | null>(null);
  const available = items.filter((item) => item.available);
  if (!available.length) return null;
  return (
    <section className="leader-preview" aria-label="本场领队预览">
      <h4>
        本场领队 <small>认识新伙伴</small>
      </h4>
      <div className="leader-preview-row">
        {available.map((item) => (
          <Button type="button" variant="text" key={item.user_id} onClick={() => setSelected(item)}>
            <UserAvatar nickname={item.nickname} url={item.avatar_url} size="60px" />
            <b>{item.nickname}</b>
            <span className="leader-preview-role">{leaderRoleLabel(item.role, item.role_name)}</span>
            {item.tags.length > 0 && <small>{item.tags.slice(0, 2).join(" · ")}</small>}
          </Button>
        ))}
      </div>
      {selected && (
        <AdminDialog title="本场人物" closeLabel="关闭" placement="compact" onClose={() => setSelected(null)}>
          <div className="person-preview-detail">
            <UserAvatar nickname={selected.nickname} url={selected.avatar_url} size="80px" />
            <h3>{selected.nickname}</h3>
            <Tag size="small" variant="light" theme="primary">{leaderRoleLabel(selected.role, selected.role_name)}</Tag>
            <div className="leader-tags">
              {selected.tags.map((tag) => (
                <Tag key={tag} size="small" variant="light-outline">{tag}</Tag>
              ))}
            </div>
            {selected.description && <p className="person-description">{selected.description}</p>}
          </div>
        </AdminDialog>
      )}
    </section>
  );
}
