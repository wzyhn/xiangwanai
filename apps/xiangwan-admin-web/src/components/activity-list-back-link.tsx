"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { activityEditorHref, activityListReturnHref } from "@/lib/activity-list-navigation";

type Props = { className?: string; children: ReactNode; fallbackHref?: string };
function BackLink({ className, children, fallbackHref }: Props) {
  const params = useSearchParams();
  return (
    <Link
      className={className}
      href={activityListReturnHref(params.get("return_to") || fallbackHref || null)}
    >
      {children}
    </Link>
  );
}
export function ActivityListBackLink(props: Props) {
  return (
    <Suspense
      fallback={
        <Link className={props.className} href={props.fallbackHref || "/activities"}>
          {props.children}
        </Link>
      }
    >
      <BackLink {...props} />
    </Suspense>
  );
}

function ContextLink({ path, fallbackHref, ...props }: Props & { path: string }) {
  const params = useSearchParams();
  return (
    <Link
      {...props}
      href={activityEditorHref(path, params.get("return_to") || fallbackHref || "/activities")}
    />
  );
}
export function ActivityListContextLink(props: Props & { path: string }) {
  return (
    <Suspense
      fallback={
        <Link
          className={props.className}
          href={activityEditorHref(props.path, props.fallbackHref || "/activities")}
        >
          {props.children}
        </Link>
      }
    >
      <ContextLink {...props} />
    </Suspense>
  );
}
