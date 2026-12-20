"use client";

import { useEffect, useState } from "react";
import { api, displayError } from "@/lib/api";

export type PresentationRole = {
  code: string;
  name: string;
  active: boolean;
  version: number;
  reference_count: number;
};
export function usePresentationRoles() {
  const [items, setItems] = useState<PresentationRole[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    void api<{ items: PresentationRole[] }>("/presentation-roles")
      .then((value) => {
        if (active) {
          setItems(value.items);
          setError("");
        }
      })
      .catch((reason) => {
        if (active) setError(displayError(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  async function reload() {
    setLoading(true);
    setError("");
    try {
      const value = await api<{ items: PresentationRole[] }>("/presentation-roles");
      setItems(value.items);
    } catch (reason) {
      setError(displayError(reason));
    } finally {
      setLoading(false);
    }
  }
  return { items, error, loading, reload };
}
