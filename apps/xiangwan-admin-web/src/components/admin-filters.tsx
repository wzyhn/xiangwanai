"use client";

import { useId, useState, type ReactNode } from "react";
import { FilterSortIcon } from "tdesign-icons-react";
import { Button } from "tdesign-react";

// Filters stay mounted when collapsed: no lost edits or duplicated IDs.
export function AdminFilters({ children, summary }: { children: ReactNode; summary: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="admin-filters">
      <div className="admin-filter-summary">
        <span>{summary}</span>
        <Button
          tag="button"
          type="button"
          variant="outline"
          icon={<FilterSortIcon aria-hidden="true" />}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          {open ? "收起筛选" : "筛选条件"}
        </Button>
      </div>
      <div id={id} className={`filter-row admin-filter-fields ${open ? "expanded" : ""}`}>
        {children}
      </div>
    </div>
  );
}
