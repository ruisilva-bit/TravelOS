/** A half-sent form kept in the visitor's own browser. Every access is guarded: storage can be blocked. */
const keyFor = (slug: string): string => `travelos-form-draft:${slug}`;

export const saveDraft = (slug: string, answers: Record<string, unknown>): void => {
  try {
    localStorage.setItem(keyFor(slug), JSON.stringify(answers));
  } catch {
    // Storage full or blocked: the draft is simply not kept.
  }
};

export const loadDraft = (slug: string): Record<string, unknown> | null => {
  try {
    const raw = localStorage.getItem(keyFor(slug));
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

export const clearDraft = (slug: string): void => {
  try {
    localStorage.removeItem(keyFor(slug));
  } catch {
    // Nothing to clear.
  }
};

const named = (root: ParentNode, name: string): HTMLInputElement[] =>
  [...root.querySelectorAll<HTMLInputElement>("[name]")].filter(
    (control) => control.getAttribute("name") === name,
  );

/** Puts a saved draft back into the drawn form, matching inputs by their `name`. */
export const fillDraft = (root: ParentNode, answers: Record<string, unknown>): void => {
  for (const [key, value] of Object.entries(answers)) {
    if (typeof value === "string" || typeof value === "number") {
      const control = named(root, key)[0];
      if (control !== undefined && control.type !== "checkbox") control.value = String(value);
    } else if (typeof value === "boolean") {
      const box = named(root, key).find((control) => control.type === "checkbox");
      if (box !== undefined) box.checked = value;
    } else if (Array.isArray(value)) {
      const wanted = new Set(value.filter((item): item is string => typeof item === "string"));
      for (const box of named(root, key)) box.checked = wanted.has(box.value);
    } else if (typeof value === "object" && value !== null) {
      const range = value as { start?: unknown; end?: unknown };
      for (const [suffix, part] of [
        ["start", range.start],
        ["end", range.end],
      ] as const) {
        const input = named(root, `${key}_${suffix}`)[0];
        if (input !== undefined && typeof part === "string") input.value = part;
      }
    }
  }
};
