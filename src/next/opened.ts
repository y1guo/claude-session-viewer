import { useState } from "react";

const KEY = "next.opened";
const KEEP = 20;
const read = (): string[] => {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(ids) ? ids.filter((i) => typeof i === "string") : [];
  } catch {
    return [];
  }
};

/** The sessions opened in this browser, newest first, and how to put one on top; quietly, the order here stays until the next one. */
export function useOpened(): [ids: string[], add: (id: string, quietly: boolean) => void] {
  const [ids, setIds] = useState(read);
  return [ids, (id, quietly) => {
    // Read again: another tab may have added some.
    const next = [id, ...read().filter((i) => i !== id)].slice(0, KEEP);
    localStorage.setItem(KEY, JSON.stringify(next));
    if (!quietly) setIds(next);
  }];
}
