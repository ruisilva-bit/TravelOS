import { SHARE_NOT_FOUND_HTML } from "./share-page-renderer.js";

// The renderer itself lives in @travelos/proposal-renderer so the public site draws the same page.
export {
  formatLongDate,
  formatMoney,
  renderProposalPage,
  type ProposalPageView,
} from "@travelos/proposal-renderer";

// Unknown, expired and contract-violating links must be indistinguishable from a missing trip link.
export const PROPOSAL_NOT_FOUND_HTML = SHARE_NOT_FOUND_HTML;
