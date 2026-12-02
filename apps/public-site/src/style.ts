import { PROPOSAL_STYLE } from "@travelos/proposal-renderer";

/**
 * Applies the proposal stylesheet without an inline `<style>` element, so the page can run with
 * `style-src 'self'`. A constructed stylesheet is not an inline style. Older browsers get a `<style>` element.
 */
export const applyProposalStyle = (doc: Document = document): void => {
  try {
    if ("adoptedStyleSheets" in doc && typeof CSSStyleSheet === "function") {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(PROPOSAL_STYLE);
      doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
      return;
    }
  } catch {
    // fall through
  }
  const style = doc.createElement("style");
  style.textContent = PROPOSAL_STYLE;
  doc.head.append(style);
};
