import { describe, expect, it } from "vitest";

import {
  groupIban,
  PROPOSAL_TEXT,
  renderProposalBody,
  renderProposalPage,
  renderProposalNotice,
  type ProposalPageView,
} from "../src/index.js";
import { sampleProposal } from "./proposal-fixture.js";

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

describe("hostile snapshot content", () => {
  const HOSTILE = [
    `<img src=x onerror=alert(1)>`,
    `"><script>alert(2)</script>`,
    `'><svg onload=alert(3)>`,
  ];
  type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
  const poisoned = () => {
    const payload = JSON.parse(JSON.stringify(sampleProposal({ withImages: true }))) as Json;
    payload.agency.displayName = HOSTILE[0];
    payload.quote.title = HOSTILE[1];
    payload.quote.intro = HOSTILE[2];
    payload.quote.destination = HOSTILE[0];
    payload.accommodations[0].service = HOSTILE[1];
    payload.accommodations[0].location = HOSTILE[2];
    payload.days[0].title = HOSTILE[0];
    payload.options[0].service = HOSTILE[1];
    payload.included[0].label = HOSTILE[2];
    payload.included[0].items = HOSTILE;
    payload.excluded = HOSTILE;
    return payload as ReturnType<typeof sampleProposal>;
  };

  for (const mode of ["public", "lan"] as const) {
    it(`escapes every text in ${mode} mode`, () => {
      const html = renderProposalBody(view({ mode, payload: poisoned(), state: "ACCEPTED" }));
      const bare = html.replace(/"[^"]*"/gu, '""');
      expect(bare).not.toMatch(/<img src=x|<script|<svg|<[a-z][^>]*\son(?:error|load)=/iu);
      expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    });
  }

  it("drops javascript: and http: image addresses", () => {
    const payload = sampleProposal({ withImages: true });
    payload.quote.heroImageUrl = "javascript:alert(1)";
    payload.accommodations[0]!.imageUrl = "http://insecure.example.test/a.jpg";
    payload.otherServices[0]!.imageUrl = "JaVaScRiPt:alert(2)";
    const html = renderProposalBody(view({ payload }));
    expect(html).not.toMatch(/javascript:|http:\/\/insecure/iu);
    expect(html).not.toContain("<img");
  });

  it("a non-number head count cannot inject markup or break the traveller count", () => {
    const payload = sampleProposal();
    (payload.quote as Record<string, unknown>)["adults"] = "<img src=x onerror=alert(4)>";
    (payload.quote as Record<string, unknown>)["children"] = '"><script>';
    const html = renderProposalBody(view({ payload, state: "ACCEPTED" }));
    expect(html).not.toMatch(/<img src=x|<script/iu);
    expect(html).toContain('data-travellers="1"');
  });
});

describe("payment block", () => {
  const payment = {
    currency: "EUR",
    depositMinor: "103500",
    balanceMinor: "241500",
    balanceDueDate: "2027-05-15",
    iban: "PT50000201231234567890154",
    paymentInstructions: "Indique o número da proposta.",
    beneficiary: "Agência <b>Exemplo</b>",
  };

  it("shows the deposit, the IBAN in groups of four, the beneficiary and the balance date", () => {
    const html = renderProposalBody(view({ state: "ACCEPTED", payment }));
    expect(html).toContain("PT50 0002 0123 1234 5678 9015 4");
    expect(html).toMatch(/1\s035,00/u);
    expect(html).toContain("Agência &lt;b&gt;Exemplo&lt;/b&gt;");
    expect(html).not.toContain("<b>Exemplo");
    expect(html).toContain("Indique o número da proposta.");
    expect(html).toContain("15 de maio de 2027");
    expect(html).not.toContain("peça-o");
  });

  it("without an IBAN it tells the customer to ask the agency", () => {
    const { iban: _iban, ...rest } = payment;
    for (const p of [rest, null]) {
      const html = renderProposalBody(view({ state: "ACCEPTED", payment: p }));
      expect(html).toContain("Se ainda não tem o IBAN da agência, peça-o");
    }
  });

  it("without any payment block the same fallback shows", () => {
    expect(renderProposalBody(view({ state: "ACCEPTED" }))).toContain("peça-o");
  });

  it("groups compact IBANs", () => {
    expect(groupIban("PT50000201231234567890154")).toBe("PT50 0002 0123 1234 5678 9015 4");
  });

  it("an expired notice names the day when it is known", () => {
    expect(renderProposalNotice("expired", "2027-03-15")).toContain(
      "expirou em 15 de março de 2027",
    );
  });
});

describe("quote pictures", () => {
  const COVER = "0198c9a0-0000-7000-8000-000000000001";
  const ROOM = "0198c9a0-0000-7000-8000-000000000002";
  const withPictures = () => {
    const payload = sampleProposal();
    return {
      ...payload,
      quote: { ...payload.quote, coverImage: { imageId: COVER, caption: "Capa" } },
      accommodations: payload.accommodations.map((stay, index) =>
        index === 0
          ? { ...stay, images: [{ imageId: ROOM, caption: "Quarto <b>duplo</b>" }] }
          : stay,
      ),
    };
  };

  it("the public page draws them through the injected URL builder, escaped", () => {
    const html = renderProposalBody(
      view({
        payload: withPictures(),
        imageUrl: (id) => `https://fn.test/download?file=${id}&inline=1`,
      }),
    );
    expect(html).toContain(`<img src="https://fn.test/download?file=${COVER}&amp;inline=1"`);
    expect(html).toContain(`file=${ROOM}&amp;inline=1`);
    expect(html).toContain("Quarto &lt;b&gt;duplo&lt;/b&gt;");
    expect(html).not.toContain("<b>duplo</b>");
  });

  it("the LAN page uses /v/<token>/images/<id> by default, and leaves them out without a token", () => {
    const token = "a".repeat(43);
    const lan = renderProposalBody(view({ payload: withPictures(), mode: "lan", token }));
    expect(lan).toContain(`src="/v/${token}/images/${COVER}"`);
    expect(lan).toContain(`/v/${token}/images/${ROOM}`);
    const none = renderProposalBody(view({ payload: withPictures(), mode: "lan", token: "" }));
    expect(none).not.toContain("/images/");
  });

  it("never puts a malformed id into a URL", () => {
    const payload = withPictures();
    const bad = {
      ...payload,
      quote: { ...payload.quote, coverImage: { imageId: '"><x', caption: null } },
    };
    const html = renderProposalBody(view({ payload: bad, imageUrl: (id) => `/x/${id}` }));
    expect(html).not.toContain('/x/"');
    expect(html).not.toContain("><x");
    expect(html).toContain(`/x/${ROOM}`);
  });
});

describe("print stylesheet", () => {
  const printBlock = (html: string): string => {
    const style = /<style>([\s\S]*?)<\/style>/u.exec(html)?.[1] ?? "";
    const start = style.indexOf("@page");
    return start < 0 ? "" : style.slice(start);
  };

  it("is an A4 document: no chrome, page breaks only before Programa and Informações, pictures that fit", () => {
    const html = renderProposalPage(view({ state: "SENT" }));
    const css = printBlock(html);
    expect(css).toContain("@page{size:A4;");
    expect(css).toMatch(/\.top,[^{]*\.accept form[^{]*\{display:none!important\}/u);
    expect(css).toContain("section.sec{padding-top:1.2rem;break-before:auto");
    expect(css).toContain("section#programa,section#informacoes{break-before:page}");
    expect(css).not.toMatch(/section\.sec\{[^}]*break-before:page/u);
    expect(css).toMatch(/\.card,[^{]*\.timeline li[^{]*\{break-inside:avoid/u);
    expect(css).toContain("max-height:9cm");
    expect(css).not.toContain("http");
  });

  it("keeps the same print rules on the staff preview and the public page", () => {
    expect(printBlock(renderProposalPage(view({ state: "PREVIEW" })))).toBe(
      printBlock(renderProposalPage(view())),
    );
  });

  it("print stylesheet snapshot", () => {
    expect(printBlock(renderProposalPage(view()))).toMatchSnapshot();
  });
});

describe("image credits", () => {
  const credited = {
    ...sampleProposal(),
    imageCredits: [
      {
        author: "Ana <Silva>",
        licence: "CC BY-SA 4.0",
        licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0",
        sourceUrl: "https://commons.wikimedia.org/wiki/File:Castelo.jpg",
      },
      { author: null, licence: "CC0", licenceUrl: null, sourceUrl: null },
    ],
  };

  it("lists the credits at the end, escaped, with the licence and source linked", () => {
    const html = renderProposalBody(view({ payload: credited }));
    expect(html).toContain("Créditos das imagens");
    expect(html).toContain("Ana &lt;Silva&gt;");
    expect(html).toContain('href="https://commons.wikimedia.org/wiki/File:Castelo.jpg"');
    expect(html).toContain('href="https://creativecommons.org/licenses/by-sa/4.0"');
    expect(html).toContain("Autor desconhecido");
    expect(html).not.toContain("<Silva>");
  });

  it("shows nothing when no picture has credits", () => {
    const html = renderProposalBody(view());
    expect(html).not.toContain("Créditos das imagens");
  });
});
