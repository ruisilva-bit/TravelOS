import { describe, expect, it } from "vitest";

import {
  PROPOSAL_TEXT,
  renderProposalBody,
  renderProposalNotice,
  type ProposalPageView,
} from "../src/index.js";
import { sampleProposal } from "../../../apps/admin-api/test/proposal-fixture.js";

const view = (over: Partial<ProposalPageView> = {}): ProposalPageView => ({
  payload: sampleProposal(),
  token: "",
  isLatest: true,
  state: "SENT",
  accepted: null,
  flash: null,
  today: "2027-02-01",
  mode: "public",
  ...over,
});

describe("public mode", () => {
  it("wires the buttons by script, with no POST form and no inline style", () => {
    const html = renderProposalBody(view());
    expect(html).toContain('data-public-action="accept"');
    expect(html).toContain('data-public-action="request-changes"');
    expect(html).toContain('maxlength="2000"');
    expect(html).not.toContain("method=");
    expect(html).not.toContain("/accept");
    expect(html).not.toMatch(/\sstyle=/u);
  });

  it("shows Próximos passos with the deposit once accepted, and no accept form", () => {
    const html = renderProposalBody(view({ state: "ACCEPTED" }));
    expect(html).toContain("Próximos passos");
    expect(html).toContain('id="viajantes"');
    expect(html).toContain("Proposta aceite — obrigado!");
    expect(html).not.toContain('data-public-action="accept"');
  });

  it("the LAN mode stays free of the public-only sections", () => {
    const html = renderProposalBody(view({ mode: "lan", state: "ACCEPTED" }));
    expect(html).not.toContain("Próximos passos");
  });

  it("notices say what the LAN banners say", () => {
    expect(renderProposalNotice("superseded")).toContain(PROPOSAL_TEXT.superseded);
    expect(renderProposalNotice("expired")).toContain("Esta proposta expirou.");
  });
});
