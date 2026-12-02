import type { RenderFont, RenderStyle } from "./types.js";

/** The only fonts a form may use: system stacks, so the widget loads nothing from the internet. */
export const FONT_STACKS: Readonly<Record<RenderFont, string>> = {
  system: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  serif: 'Georgia, "Times New Roman", Times, serif',
  rounded: 'ui-rounded, "Hiragino Maru Gothic ProN", "Nunito", "Segoe UI", system-ui, sans-serif',
};

const DEFAULT_PRIMARY = "#0f766e";
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/u;

/** Black or white, whichever reads better on the primary colour (WCAG relative luminance). */
export const onPrimary = (hex: string): string => {
  const channel = (offset: number): number => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance > 0.4 ? "#111827" : "#ffffff";
};

/** The CSS custom properties for a style. Unsafe values fall back to safe ones. */
export const styleVariables = (style: RenderStyle): Record<string, string> => {
  const primary = HEX_COLOR.test(style.primary) ? style.primary.toLowerCase() : DEFAULT_PRIMARY;
  const radius = Number.isFinite(style.radius)
    ? Math.min(24, Math.max(0, Math.round(style.radius)))
    : 8;
  const stack = Object.hasOwn(FONT_STACKS, style.font)
    ? FONT_STACKS[style.font]
    : FONT_STACKS.system;
  return {
    "--tos-primary": primary,
    "--tos-on-primary": onPrimary(primary),
    "--tos-radius": `${radius}px`,
    "--tos-font": stack,
  };
};

/** Mobile-first rules, scoped to the widget's own root class. */
export const WIDGET_CSS = `
.tos-form{box-sizing:border-box;max-width:40rem;margin:0 auto;padding:1rem;font-family:var(--tos-font);font-size:1rem;line-height:1.5;color:#1f2937}
.tos-form *,.tos-form *::before,.tos-form *::after{box-sizing:inherit}
.tos-form h2{margin:0 0 .5rem;font-size:1.5rem;line-height:1.25}
.tos-form p{margin:0}
.tos-intro{margin-bottom:1rem!important;color:#374151}
.tos-field{margin:0 0 1rem;padding:0;border:0;min-width:0}
.tos-label,.tos-field legend{display:block;margin:0 0 .25rem;padding:0;font-weight:600}
.tos-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.tos-req{color:#b42318;margin-left:.2rem}
.tos-help{margin:0 0 .35rem!important;font-size:.875rem;color:#4b5563}
.tos-input{display:block;width:100%;min-height:2.75rem;padding:.5rem .75rem;border:1px solid #6b7280;border-radius:var(--tos-radius);background:#fff;color:#111827;font:inherit}
textarea.tos-input{min-height:6rem;resize:vertical}
.tos-input[aria-invalid="true"]{border-color:#b42318;border-width:2px}
.tos-form :focus-visible{outline:2px solid currentColor;outline-offset:2px;box-shadow:0 0 0 2px #fff}
.tos-dates{display:grid;gap:.5rem}
.tos-date{display:block}
.tos-date span{display:block;font-size:.875rem;color:#374151}
.tos-option,.tos-check{display:flex;align-items:flex-start;gap:.6rem;min-height:2.75rem;padding:.3rem 0}
.tos-option input,.tos-check input{flex:none;width:1.25rem;height:1.25rem;margin:.2rem 0 0;accent-color:var(--tos-primary)}
.tos-error{margin:.3rem 0 0!important;font-size:.875rem;font-weight:600;color:#b42318}
.tos-summary,.tos-fail{margin:0 0 1rem;padding:.75rem 1rem;border:2px solid #b42318;border-radius:var(--tos-radius);color:#b42318;font-weight:600;background:#fff5f5}
.tos-button{display:inline-block;min-height:2.75rem;padding:.6rem 1.5rem;border:0;border-radius:var(--tos-radius);background:var(--tos-primary);color:var(--tos-on-primary);font:inherit;font-weight:600;cursor:pointer}
.tos-button:disabled{opacity:.55;cursor:not-allowed}
.tos-note{margin-top:.75rem!important;font-size:.875rem;color:#4b5563}
.tos-thanks{padding:1rem;border:2px solid var(--tos-primary);border-radius:var(--tos-radius)}
.tos-thanks:focus{outline:none}
[hidden]{display:none!important}
@media (min-width:36rem){.tos-dates{grid-template-columns:1fr 1fr}.tos-form{padding:1.5rem}}
@media (prefers-reduced-motion:reduce){.tos-form *{transition:none!important;animation:none!important}}
`;

const adopted = new WeakMap<Document, CSSStyleSheet>();

/**
 * Makes the widget CSS available to `root` without an inline `<style>` element, because the host
 * website may forbid those in its Content-Security-Policy. A constructed stylesheet is not an inline
 * style, so it is allowed everywhere; browsers without it get the `<style>` fallback.
 */
export const attachWidgetStyles = (root: HTMLElement): void => {
  const doc = root.ownerDocument;
  try {
    if ("adoptedStyleSheets" in doc && typeof CSSStyleSheet === "function") {
      const existing = adopted.get(doc);
      if (existing !== undefined && doc.adoptedStyleSheets.includes(existing)) return;
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(WIDGET_CSS);
      doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
      adopted.set(doc, sheet);
      return;
    }
  } catch {
    // fall through to the <style> element
  }
  const style = doc.createElement("style");
  style.textContent = WIDGET_CSS;
  root.prepend(style);
};
