"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Select, type InputRef, type PopupRef } from "tdesign-react";

type Option = { value: string; label: string };
// Select 1.18.4 forwards the SelectInput instance at runtime.
type Control = Pick<InputRef, "inputElement"> & Pick<PopupRef, "getPopupContentElement">;

const popupProps = {
  attach: (trigger?: HTMLElement) => trigger?.closest("dialog") ?? document.body,
  destroyOnClose: true,
  overlayInnerStyle: (trigger: HTMLElement) => ({ width: trigger.getBoundingClientRect().width }),
};

export function ActivitySelect({
  label, field, value, options, onChange, disabled, required, filterable,
}: {
  label: string;
  field?: string;
  value: string;
  options: Option[];
  onChange: (value: string) => void;
  disabled?: boolean;
  required?: boolean;
  filterable?: boolean;
}) {
  const control = useRef<Control | null>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const visible = open && !disabled;

  function changeOpen(next: boolean) {
    setOpen(next);
    if (!next) setSearch("");
  }

  useEffect(() => {
    if (!disabled) return;
    setOpen(false);
    setSearch("");
  }, [disabled]);

  function bindControl(ref: HTMLDivElement | null) {
    control.current = ref as unknown as Control | null;
    const input = control.current?.inputElement;
    if (!input) return;
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-label", label);
    input.setAttribute("aria-expanded", String(visible));
    input.setAttribute("aria-autocomplete", filterable ? "list" : "none");
    if (required) input.setAttribute("aria-required", "true");
    else input.removeAttribute("aria-required");
    if (field) input.dataset.activityField = field;
    input.dataset.selectedValue = value;
  }

  useEffect(() => {
    if (!visible) return;
    const input = control.current?.inputElement;
    if (!input) return;
    let observer: MutationObserver | undefined;
    let frame = 0;
    let attempts = 0;
    const bindList = () => {
      const panel = control.current?.getPopupContentElement?.();
      if (!panel) {
        if (attempts++ < 15) frame = requestAnimationFrame(bindList);
        return;
      }
      const sync = () => {
        const list = panel.querySelector<HTMLElement>(".t-select__list");
        if (!list) {
          input.removeAttribute("aria-controls");
          input.removeAttribute("aria-activedescendant");
          return;
        }
        list.id = listId;
        list.setAttribute("role", "listbox");
        input.setAttribute("aria-controls", listId);
        input.removeAttribute("aria-activedescendant");
        list.querySelectorAll<HTMLElement>("li.t-select-option").forEach((item, index) => {
          item.id = `${listId}-${index}`;
          item.setAttribute("role", "option");
          item.setAttribute("aria-selected", String(item.classList.contains("t-is-selected")));
          if (item.classList.contains("t-select-option__hover")) {
            input.setAttribute("aria-activedescendant", item.id);
          }
        });
      };
      sync();
      observer = new MutationObserver(sync);
      observer.observe(panel, { subtree: true, childList: true, attributeFilter: ["class"] });
    };
    frame = requestAnimationFrame(bindList);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      input.removeAttribute("aria-controls");
      input.removeAttribute("aria-activedescendant");
    };
  }, [visible, listId]);

  return (
    <div className="activity-select" onKeyDownCapture={(event) => {
      if (disabled) return;
      if (event.key === "Enter" && event.nativeEvent.isComposing) {
        event.stopPropagation();
        return;
      }
      if (visible && ["Enter", "ArrowDown", "ArrowUp"].includes(event.key)) {
        const panel = control.current?.getPopupContentElement?.();
        const selector = event.key === "Enter" ? ".t-select-option__hover" : "li.t-select-option";
        if (!panel?.querySelector(selector)) {
          // Filtering can leave a stale keyboard index inside Select 1.18.4.
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
      if (event.key === "Tab" && visible) {
        changeOpen(false);
      } else if (event.key === "Escape" && visible) {
        // Let Select clear its search and close before the native modal handles Escape.
        event.preventDefault();
      } else if (!visible && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(true);
      }
    }}>
      <Select ref={bindControl} value={value} options={options} disabled={disabled}
        filterable={filterable} inputValue={filterable ? search : undefined} onInputChange={filterable ? setSearch : undefined}
        onEnter={({ e }) => e.preventDefault()}
        popupVisible={visible} onPopupVisibleChange={changeOpen} popupProps={popupProps}
        onChange={(next) => { if (typeof next === "string" && next !== value) onChange(next); }} />
    </div>
  );
}
