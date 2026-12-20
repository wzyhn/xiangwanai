"use client";

import { Button } from "tdesign-react";

type Props = {
  hidden?: boolean;
  groupJoinHref?: string;
  basicHref?: string;
  detailsHref?: string;
  leadersHref?: string;
  questionnaireHref?: string;
  previousHref?: string;
};

export function ActivityEditorNav({
  hidden,
  groupJoinHref,
  basicHref = "#activity-basic",
  detailsHref = "#activity-details",
  leadersHref = "#activity-leaders",
  previousHref = "#activity-previous",
  questionnaireHref = "#activity-questionnaire",
}: Props) {
  return (
    <nav className="activity-editor-nav" aria-label="活动编辑模块" hidden={hidden}>
      {[
        { label: "基础信息", href: basicHref },
        { label: "活动详情", href: detailsHref },
        { label: "本场领队", href: leadersHref },
        { label: "往期精彩", href: previousHref },
        { label: "报名问卷", href: questionnaireHref },
        ...(groupJoinHref ? [{ label: "报名须知与成功页", href: groupJoinHref }] : []),
      ].map((item) =>
        item.href ? (
          <Button key={item.label} tag="a" href={item.href} size="small" variant="outline">
            {item.label}
          </Button>
        ) : (
          <Button key={item.label} tag="button" size="small" variant="outline" type="button"
            disabled aria-disabled="true" title="此模块尚未接入活动编辑">
            {item.label}
          </Button>
        ),
      )}
    </nav>
  );
}
