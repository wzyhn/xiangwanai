"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronDownIcon } from "tdesign-icons-react";
import { Button } from "tdesign-react";

export function AdminFormDisclosure({ title, summary, children }: {
  title: string;
  summary?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section className="panel queue-disclosure" aria-labelledby={`${id}-title`}>
      <div className="panel-head">
        <div>
          <h2 id={`${id}-title`}>{title}</h2>
          {summary && <p>{summary}</p>}
        </div>
        <Button tag="button" type="button" variant="outline" className="queue-disclosure-button"
          icon={<ChevronDownIcon aria-hidden="true" />} aria-label={`${open ? "收起" : "展开"}${title}`}
          aria-expanded={open} aria-controls={id} onClick={() => setOpen((value) => !value)}>
          {open ? "收起" : "展开"}
        </Button>
      </div>
      <div id={id} hidden={!open}>{open && children}</div>
    </section>
  );
}
