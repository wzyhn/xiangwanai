"use client";

import type { ReactNode } from "react";
import { BaseTable, Loading, type BaseTableCol, type BaseTableRef, type TableRowData } from "tdesign-react";

export function AdminTDesignTable<Row extends TableRowData>({
  data, rowKey, columns, empty, loadingText,
}: {
  data: Row[];
  rowKey: string;
  columns: Array<BaseTableCol<Row> & { title: string }>;
  empty?: ReactNode;
  loadingText?: string;
}) {
  function bindTable(ref: BaseTableRef | null) {
    const table = ref?.tableHtmlElement;
    if (!table) return;
    table.classList.add("admin-data-table");
    // Preserve table semantics when phone layouts display each row as a grid.
    table.setAttribute("role", "table");
    table.querySelectorAll("thead, tbody").forEach(group => group.setAttribute("role", "rowgroup"));
    table.querySelector(".t-table__empty-row")?.setAttribute("role", "row");
    table.querySelector(".t-table__empty-row > td")?.setAttribute("role", "cell");
  }

  return <BaseTable
    ref={bindTable}
    className="table-wrap admin-data-wrap admin-tdesign-table"
    rowKey={rowKey}
    data={data}
    empty={<div className="empty-cell">
      {loadingText ? <div role="status"><Loading size="small" text={loadingText} /></div> : empty}
    </div>}
    rowAttributes={{ role: "row" }}
    columns={columns.map((column, index) => ({
      ...column,
      attrs: ({ type }) => type === "td" ? {
        role: "cell",
        "data-label": column.title,
        "data-primary": index === 0,
        "data-actions": column.title === "操作",
      } : { role: "columnheader", scope: "col" },
    }))}
  />;
}
