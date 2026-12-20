"use client";

import { useEffect, useState } from "react";
import { api, displayError } from "@/lib/api";
import { activityTypeLabels, validateActivityTypeCatalogue } from "@/lib/activity-types";
import type { ManagedActivityType } from "@/lib/types";

let catalogue: ManagedActivityType[] | null = null;
let request: Promise<ManagedActivityType[]> | null = null;
const listeners = new Set<() => void>();

export function updateActivityTypes(items: ManagedActivityType[]) {
  catalogue = validateActivityTypeCatalogue(items);
  for (const listener of listeners) listener();
}

export function readActivityTypes(refresh = false): Promise<ManagedActivityType[]> {
  if (request) return request;
  if (catalogue && !refresh) return Promise.resolve(catalogue);
  request = api<{ items?: unknown } | null>("/activity-types")
    .then((response) => {
      const items = validateActivityTypeCatalogue(response?.items);
      updateActivityTypes(items);
      return items;
    })
    .finally(() => {
      request = null;
    });
  return request;
}

export function useActivityTypes() {
  const [items, setItems] = useState<ManagedActivityType[]>(() => catalogue || []);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    const listener = () => {
      if (active && catalogue) {
        setItems(catalogue);
        setError("");
      }
    };
    listeners.add(listener);
    void readActivityTypes(true)
      .then(listener)
      .catch((reason) => {
        if (active) setError(displayError(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      listeners.delete(listener);
    };
  }, []);
  async function reload() {
    setLoading(true);
    setError("");
    try {
      return await readActivityTypes(true);
    } catch (reason) {
      setError(displayError(reason));
      throw reason;
    } finally {
      setLoading(false);
    }
  }
  return {
    items,
    error,
    loading,
    reload,
    labels: {
      ...activityTypeLabels,
      ...Object.fromEntries(items.map((item) => [item.code, item.name])),
    },
  };
}
