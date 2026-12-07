import type { QuotePaymentV1, QuoteProposalV1 } from "@travelos/contracts/share";

import { PROPOSAL_STYLE } from "./style.js";

export const escapeHtml = (value: string): string =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

export interface ProposalPageView {
  payload: QuoteProposalV1;
  token: string;
  isLatest: boolean;
  /** Quote state of the sent version: SENT, ACCEPTED, DECLINED, EXPIRED, or PREVIEW for a staff draft. */
  state: string;
  accepted: { name: string; at: string } | null;
  flash: "accepted" | "error" | null;
  /** Today in ISO date form (YYYY-MM-DD), supplied by the caller so rendering stays pure. */
  today: string;
  /**
   * "lan" (default): the staff-network page with plain POST forms. "public": the internet page, whose
   * buttons are wired by script (data-public-action) and which adds "Próximos passos" after acceptance.
   */
  mode?: "lan" | "public";
  /** Public mode, after acceptance: where to pay. Absent or without an IBAN, the customer is told to ask the agency. */
  payment?: QuotePaymentV1 | null;
  /**
   * Where the bytes of a snapshot picture (named by id) come from. Returns null to leave the picture out.
   * Absent: the LAN route `/v/<token>/images/<id>` when the page has a token, otherwise no pictures.
   * The public site injects the website download URL.
   */
  imageUrl?: (imageId: string) => string | null;
}

/** The URL of a snapshot picture. Only a well-formed id is ever put into a URL. */
const IMAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const pictureUrl = (view: ProposalPageView, imageId: string): string | null => {
  if (!IMAGE_ID.test(imageId)) return null;
  if (view.imageUrl !== undefined) return view.imageUrl(imageId);
  return view.token === "" ? null : `/v/${encodeURIComponent(view.token)}/images/${imageId}`;
};

type PictureRef = { readonly imageId: string; readonly caption: string | null };

/** The pictures a line carries, as a small gallery; empty text when there are none to show. */
const renderGallery = (
  view: ProposalPageView,
  refs: readonly PictureRef[] | undefined,
  alt: string,
): string => {
  const items = (refs ?? []).flatMap((ref) => {
    const url = pictureUrl(view, ref.imageId);
    if (url === null) return [];
    return [
      `<figure><img src="${e(url)}" alt="${e(ref.caption ?? alt)}" loading="lazy" referrerpolicy="no-referrer">${
        ref.caption === null || ref.caption === ""
          ? ""
          : `<figcaption>${e(ref.caption)}</figcaption>`
      }</figure>`,
    ];
  });
  return items.length === 0 ? "" : `<div class="gal">${items.join("")}</div>`;
};

/** "Créditos das imagens": one line per credited picture (author · licence), linked to the source and the licence. */
const renderCredits = (credits: QuoteProposalV1["imageCredits"]): string => {
  if (credits === undefined || credits.length === 0) return "";
  const items = credits.map((credit) => {
    const author = e(credit.author ?? "Autor desconhecido");
    const byline =
      credit.sourceUrl === null
        ? author
        : `<a href="${e(credit.sourceUrl)}" rel="noopener noreferrer">${author}</a>`;
    const licence =
      credit.licenceUrl === null
        ? e(credit.licence)
        : `<a href="${e(credit.licenceUrl)}" rel="noopener noreferrer">${e(credit.licence)}</a>`;
    return `<li>${byline} · ${licence}</li>`;
  });
  return `<section class="sec" id="creditos">${sectionHead("Créditos das imagens", "Imagens com licença livre")}<ul class="cred">${items.join("")}</ul></section>`;
};

/** Customer-facing sentences shared by the LAN page and the public page, so both say exactly the same. */
export const PROPOSAL_TEXT = {
  superseded: "Esta proposta foi atualizada. Peça o link mais recente à agência.",
  declined: "Esta proposta já não está disponível. Contacte a agência.",
  expiredOn: (date: string): string =>
    `Esta proposta expirou em ${date}. Contacte a agência para uma nova validade.`,
  /** Only for the public page, where an expired link no longer carries the proposal (and its date). */
  expired: "Esta proposta expirou. Contacte a agência para uma nova validade.",
  accepted: "Proposta aceite — obrigado!",
  unavailable: "Esta ligação não existe, expirou ou foi revogada.",
} as const;

type Money = QuoteProposalV1["totals"]["pvpFinal"];
type Flight = QuoteProposalV1["flights"][number];

const MONTHS = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];
const WEEKDAYS = [
  "domingo",
  "segunda-feira",
  "terça-feira",
  "quarta-feira",
  "quinta-feira",
  "sexta-feira",
  "sábado",
];
const NBSP = " ";
const e = escapeHtml;
const MAX_CHANGE_REQUEST_LENGTH = 2000;

const parseIso = (iso: string): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(iso);
  if (match === null) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return Number.isNaN(date.getTime()) ? null : date;
};

/** 14 de junho de 2027 */
export const formatLongDate = (iso: string): string => {
  const d = parseIso(iso);
  return d === null
    ? iso
    : `${d.getUTCDate()} de ${MONTHS[d.getUTCMonth()] ?? ""} de ${d.getUTCFullYear()}`;
};
/** 14 jun */
const shortDate = (iso: string): string => {
  const d = parseIso(iso);
  return d === null ? iso : `${d.getUTCDate()} ${(MONTHS[d.getUTCMonth()] ?? "").slice(0, 3)}`;
};
const weekday = (iso: string): string => {
  const d = parseIso(iso);
  return d === null ? "" : (WEEKDAYS[d.getUTCDay()] ?? "");
};

/** "1 234,56 €" from integer minor units; BigInt only, never floats. */
export const formatMoney = (money: Money): string => {
  const digits = money.minorUnits.padStart(money.scale + 1, "0");
  const whole = digits.slice(0, digits.length - money.scale);
  const fraction = digits.slice(digits.length - money.scale);
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/gu, NBSP);
  const symbol = money.currency === "EUR" ? "€" : money.currency;
  return `${grouped}${fraction === "" ? "" : `,${fraction}`}${NBSP}${symbol}`;
};

const formatDateTime = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const parts = new Intl.DateTimeFormat("pt-PT", {
    timeZone: "Europe/Lisbon",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(d);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
  const dayIso = `${get("year")}-${get("month").padStart(2, "0")}-${get("day").padStart(2, "0")}`;
  return `${formatLongDate(dayIso)}, ${get("hour")}:${get("minute")}`;
};

const safeImage = (url: string | null): string | null =>
  url !== null && /^https:\/\//iu.test(url) ? url : null;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

const p = (text: string | null, cls = "desc"): string =>
  text === null || text === "" ? "" : `<p class="${cls}">${e(text)}</p>`;

const sectionHead = (eyebrow: string, title: string): string =>
  `<div class="sec-head"><p class="eyebrow">${e(eyebrow)}</p><h2>${e(title)}</h2></div>`;

const renderFlight = (f: Flight): string => {
  const label =
    f.direction === "OUTBOUND"
      ? "Voo de ida"
      : f.direction === "RETURN"
        ? "Voo de regresso"
        : "Voo";
  const code = (iata: string | null): string => (iata === null ? "&nbsp;" : e(iata));
  const time = (t: string | null): string => (t === null ? "&ndash;" : e(t));
  const info = [
    f.carrier !== null || f.flightNumber !== null
      ? `<span>Voo <b>${e([f.carrier, f.flightNumber].filter((x) => x !== null).join(" "))}</b></span>`
      : "",
    f.baggage === null ? "" : `<span>Bagagem <b>${e(f.baggage)}</b></span>`,
  ].join("");
  return `<article class="card flight"><p class="dir"><span>${label}</span>${
    f.date === null ? "" : `<span>${e(weekday(f.date))}, ${e(shortDate(f.date))}</span>`
  }</p><div class="route"><div><div class="t">${time(f.departTime)}</div><div class="c">${code(f.fromIata)}</div></div><div class="line" aria-hidden="true"></div><div class="r"><div class="t">${time(f.arriveTime)}</div><div class="c">${code(f.toIata)}</div></div></div>${
    info === "" ? "" : `<div class="info">${info}</div>`
  }</article>`;
};

const renderAccommodation = (
  view: ProposalPageView,
  a: QuoteProposalV1["accommodations"][number],
): string => {
  const img = safeImage(a.imageUrl);
  const dt = (label: string, value: string | null): string =>
    value === null || value === "" ? "" : `<div><dt>${label}</dt><dd>${e(value)}</dd></div>`;
  return `<article class="card stay${img === null ? "" : " has"}">${
    img === null
      ? ""
      : `<div class="ph"><img src="${e(img)}" alt="${e(a.service)}" loading="lazy" referrerpolicy="no-referrer"></div>`
  }<div class="body"><p class="eyebrow">Alojamento</p><h3>${e(a.service)}</h3>${p(a.description)}${renderGallery(view, a.images, a.service)}<dl class="grid">${[
    dt("Localização", a.location),
    dt("Quarto", a.roomType),
    dt("Regime", a.boardBasis),
    dt("Entrada", a.startDate === null ? null : formatLongDate(a.startDate)),
    dt("Saída", a.endDate === null ? null : formatLongDate(a.endDate)),
    dt("Noites", a.nights === null ? null : String(a.nights)),
  ].join("")}</dl></div></article>`;
};

const renderGroupList = (items: readonly string[], cls: string): string =>
  items.length === 0
    ? ""
    : `<ul class="${cls}">${items.map((i) => `<li>${e(i)}</li>`).join("")}</ul>`;

const renderChanges = (): string =>
  `<section class="sec" id="alteracoes"><div class="card changes"><p class="eyebrow">Pedir alterações</p><h2>Quer mudar alguma coisa?</h2><p class="desc">Diga-nos o que gostaria de ajustar e a agência prepara uma nova proposta.</p><form data-public-action="request-changes" autocomplete="off" novalidate><label class="f">O que gostaria de mudar<textarea name="text" required maxlength="${String(MAX_CHANGE_REQUEST_LENGTH)}" rows="5"></textarea></label><p class="count" aria-live="polite"><span data-count>0</span>/${String(MAX_CHANGE_REQUEST_LENGTH)}</p><p class="form-msg" role="status" data-msg></p><button type="submit">Pedir alterações</button></form></div></section>`;

/** "PT50 0002 0123 1234 5678 9015 4": a compact IBAN in groups of four. */
export const groupIban = (iban: string): string =>
  iban
    .replace(/\s+/gu, "")
    .replace(/(.{4})/gu, "$1 ")
    .trim();

const renderPayment = (view: ProposalPageView): string => {
  const { totals, agency } = view.payload;
  const payment = view.payment ?? null;
  const contact = [agency.email, agency.phone].filter((x) => x !== undefined).join(" · ");
  const askForIban = `Se ainda não tem o IBAN da agência, peça-o${contact === "" ? " à agência" : ` (${e(contact)})`}.`;
  const money = (minor: string | undefined, fallback: Money): string =>
    formatMoney(
      minor === undefined
        ? fallback
        : {
            minorUnits: minor,
            currency: payment?.currency ?? fallback.currency,
            scale: fallback.scale,
          },
    );
  const deposit = money(payment?.depositMinor, totals.deposit);
  if (payment?.iban === undefined) {
    return `<li><strong>Pague o sinal de ${e(deposit)}</strong> por transferência bancária para confirmar a reserva. ${askForIban}</li>`;
  }
  const instructions = payment.paymentInstructions ?? "";
  return `<li><strong>Pague o sinal de ${e(deposit)}</strong> por transferência bancária para confirmar a reserva.<dl class="pay"><dt>IBAN</dt><dd class="iban">${e(groupIban(payment.iban))}</dd><dt>Beneficiário</dt><dd>${e(payment.beneficiary)}</dd>${
    instructions === "" ? "" : `<dt>Indicações</dt><dd class="desc">${e(instructions)}</dd>`
  }</dl></li>`;
};

const renderNextSteps = (view: ProposalPageView): string => {
  const { totals, quote } = view.payload;
  const payment = view.payment ?? null;
  const dueDate = payment?.balanceDueDate ?? totals.balanceDueDate;
  const balance = formatMoney(
    payment?.balanceMinor === undefined
      ? totals.balance
      : {
          minorUnits: payment.balanceMinor,
          currency: payment.currency,
          scale: totals.balance.scale,
        },
  );
  const count = Number(quote.adults) + Number(quote.children);
  return `<section class="sec" id="proximos-passos">${sectionHead("Próximos passos", "O que falta para fechar a viagem")}<div class="card steps"><ol>${renderPayment(view)}${
    dueDate === null
      ? ""
      : `<li>O saldo de ${e(balance)} é pago até ${e(formatLongDate(dueDate))}.</li>`
  }<li>Preencha os dados dos viajantes e envie uma cópia de cada documento (PDF, JPG ou PNG, até 10 MB cada).</li></ol></div><div id="viajantes" class="travellers" data-travellers="${String(Number.isInteger(count) && count > 0 ? count : 1)}"></div></section>`;
};

const renderAccept = (view: ProposalPageView): string => {
  const { quote } = view.payload;
  const formOpen =
    view.mode === "public"
      ? `<form data-public-action="accept" autocomplete="off" novalidate>`
      : `<form method="post" action="/v/${e(encodeURIComponent(view.token))}/accept" autocomplete="off">`;
  const msg = view.mode === "public" ? `<p class="form-msg" role="status" data-msg></p>` : "";
  return `<section class="sec" id="aceitar"><div class="accept act"><div><p class="eyebrow">Aceitar proposta</p><h2>Está pronto para avançar?</h2><p>Confirme o seu nome para aceitar a proposta ${e(quote.number)}. A agência entrará em contacto para os próximos passos e para o pagamento do sinal.</p></div>${formOpen}<label class="f">Nome completo<input type="text" name="name" required maxlength="120" autocomplete="name"></label><label class="ck"><input type="checkbox" name="confirm" required><span>Li e aceito a proposta e as condições.</span></label>${msg}<button type="submit">Aceitar proposta</button></form></div></section>`;
};

/** Banner and whether the accept form is available, derived from the view. */
const resolveStatus = (
  view: ProposalPageView,
): { banner: string; canAccept: boolean; accepted: boolean } => {
  const banner = (cls: string, text: string): string =>
    `<div class="banner ${cls}" role="${cls === "bad" ? "alert" : "status"}">${e(text)}</div>`;
  if (view.state === "PREVIEW") {
    return {
      banner: banner(
        "info",
        "Pré-visualização do rascunho, visível apenas à equipa. O cliente ainda não a recebeu.",
      ),
      canAccept: false,
      accepted: false,
    };
  }
  if (view.accepted !== null || view.state === "ACCEPTED") {
    const who =
      view.accepted === null
        ? ""
        : ` por ${view.accepted.name} em ${formatDateTime(view.accepted.at)}`;
    return {
      banner: banner("ok", `Proposta aceite${who} — obrigado!`),
      canAccept: false,
      accepted: true,
    };
  }
  if (!view.isLatest) {
    return {
      banner: banner("info", PROPOSAL_TEXT.superseded),
      canAccept: false,
      accepted: false,
    };
  }
  const expired = view.state === "EXPIRED" || view.payload.quote.validUntil < view.today;
  if (expired || view.state !== "SENT") {
    const text =
      view.state === "DECLINED"
        ? PROPOSAL_TEXT.declined
        : PROPOSAL_TEXT.expiredOn(formatLongDate(view.payload.quote.validUntil));
    return { banner: banner("info", text), canAccept: false, accepted: false };
  }
  if (view.flash === "error") {
    return {
      banner: banner(
        "bad",
        "Não foi possível registar a aceitação. Indique o seu nome completo e confirme que aceita as condições.",
      ),
      canAccept: true,
      accepted: false,
    };
  }
  return { banner: "", canAccept: true, accepted: false };
};

export const renderProposalBody = (view: ProposalPageView): string => {
  const { payload } = view;
  const { quote, totals, agency } = payload;
  const coverUrl = quote.coverImage == null ? null : pictureUrl(view, quote.coverImage.imageId);
  const heroImg = coverUrl ?? safeImage(quote.heroImageUrl);
  const status = resolveStatus(view);
  const travellers = [
    plural(quote.adults, "adulto", "adultos"),
    quote.children > 0 ? plural(quote.children, "criança", "crianças") : "",
  ]
    .filter((x) => x !== "")
    .join(" + ");
  const total = Number(quote.adults) + Number(quote.children);
  const outbound = payload.flights.find((f) => f.direction === "OUTBOUND");
  const origin = outbound?.fromIata ?? null;
  const dest = outbound?.toIata ?? null;
  const route = origin !== null && dest !== null ? `${origin} → ${dest}` : quote.destination;
  const dates =
    quote.startDate !== null && quote.endDate !== null
      ? `${shortDate(quote.startDate)} – ${formatLongDate(quote.endDate)}`
      : quote.startDate !== null
        ? formatLongDate(quote.startDate)
        : null;
  const fact = (label: string, value: string | null): string =>
    value === null ? "" : `<div><dt>${label}</dt><dd>${e(value)}</dd></div>`;

  const nav = [
    ["resumo", "Resumo", true],
    ["voos", "Voos", payload.flights.length > 0],
    ["alojamento", "Alojamento", payload.accommodations.length > 0],
    ["programa", "Programa", payload.days.length > 0],
    ["informacoes", "Informações", true],
  ]
    .filter((x) => x[2])
    .map((x) => `<a href="#${String(x[0])}">${String(x[1])}</a>`)
    .join("");

  const flights =
    payload.flights.length === 0
      ? ""
      : `<section class="sec" id="voos">${sectionHead("Transportes", "O caminho até ao destino")}<div class="cards2">${payload.flights.map(renderFlight).join("")}</div></section>`;
  const stays =
    payload.accommodations.length === 0
      ? ""
      : `<section class="sec" id="alojamento">${sectionHead("Estadia", "Um lugar para chamar de casa")}<div class="stays">${payload.accommodations.map((a) => renderAccommodation(view, a)).join("")}</div></section>`;
  const days =
    payload.days.length === 0
      ? ""
      : `<section class="sec" id="programa">${sectionHead("Programa", "Dia após dia")}<ol class="timeline">${payload.days
          .map(
            (d, i) =>
              `<li><span class="n" aria-hidden="true">${String(i + 1).padStart(2, "0")}</span><div class="card"><p class="eyebrow">${e(weekday(d.date))}, ${e(shortDate(d.date))}</p><h3>${e(d.title)}</h3>${p(d.description)}</div></li>`,
          )
          .join("")}</ol></section>`;
  const services =
    payload.otherServices.length === 0
      ? ""
      : `<section class="sec" id="servicos">${sectionHead("Complementos", "Outros serviços incluídos")}<div class="svc">${payload.otherServices
          .map((s) => {
            const img = safeImage(s.imageUrl);
            return `<article class="card">${
              img === null
                ? ""
                : `<img src="${e(img)}" alt="${e(s.service)}" loading="lazy" referrerpolicy="no-referrer">`
            }<div class="b"><p class="eyebrow">${e(s.category)}${s.startDate === null ? "" : ` · ${e(shortDate(s.startDate))}`}</p><h3>${e(s.service)}</h3>${p(s.description)}${renderGallery(view, s.images, s.service)}</div></article>`;
          })
          .join("")}</div></section>`;
  const options =
    payload.options.length === 0
      ? ""
      : `<section class="sec" id="opcoes">${sectionHead("Opções adicionais", "Para tornar a viagem ainda mais sua")}<div class="opts">${payload.options
          .map(
            (o) =>
              `<article class="card"><div class="opt"><h3>${e(o.service)}</h3><span class="p">+${NBSP}${e(formatMoney(o.pvp))}</span></div>${p(o.description)}</article>`,
          )
          .join(
            "",
          )}</div><p class="hint">As opções não estão incluídas no preço total acima.</p></section>`;
  const hasIncl = payload.included.length > 0 || payload.excluded.length > 0;
  const inex = !hasIncl
    ? ""
    : `<div class="inex">${
        payload.included.length === 0
          ? ""
          : `<div class="card yes"><h3>Incluído</h3>${payload.included
              .map((g) => `<h4>${e(g.label)}</h4>${renderGroupList(g.items, "yes")}`)
              .join("")}</div>`
      }${
        payload.excluded.length === 0
          ? ""
          : `<div class="card no"><h3>Não incluído</h3>${renderGroupList(payload.excluded, "no")}</div>`
      }</div>`;
  const conditions = `<div class="card cond"><h3>Condições</h3><ul><li>Proposta válida até ${e(formatLongDate(quote.validUntil))}.</li><li>Sinal de ${e(formatMoney(totals.deposit))} para confirmar a reserva${totals.balanceDueDate === null ? "" : `; saldo de ${e(formatMoney(totals.balance))} até ${e(formatLongDate(totals.balanceDueDate))}`}.</li><li>Preços e serviços sujeitos a disponibilidade no momento da reserva.</li></ul></div>`;

  const body = `<header class="top"><div class="wrap"><span class="brand">${e(agency.displayName)}</span><nav aria-label="Secções">${nav}</nav></div></header>
<main class="wrap">${status.banner}
<section class="hero ${heroImg === null ? "noimg" : "img"}">${
    heroImg === null
      ? ""
      : `<img src="${e(heroImg)}" alt="${e(quote.destination ?? quote.title)}" referrerpolicy="no-referrer">`
  }<div class="in"><p class="eyebrow">${e(quote.destination ?? "A sua viagem")} · Proposta ${e(quote.number)}</p><h1>${e(quote.title)}</h1>${p(quote.intro, "lead")}</div></section>
<dl class="facts">${fact("Datas", dates)}${fact("Duração", quote.nights === null ? null : plural(quote.nights, "noite", "noites"))}${fact("Viajantes", travellers)}${fact("Percurso", route)}</dl>
<section class="sec" id="resumo">${sectionHead("Resumo e preço", "O essencial, num relance")}<div class="price"><div class="total"><p class="eyebrow">Preço total</p><p class="big">${e(formatMoney(totals.pvpFinal))}</p><p>Preço total para ${e(plural(total, "viajante", "viajantes"))}.</p></div><div class="card"><dl class="kv"><dt>Por pessoa</dt><dd>${e(formatMoney(totals.perPerson))}</dd><dt>Sinal<span class="sub">Para confirmar a reserva</span></dt><dd>${e(formatMoney(totals.deposit))}</dd><dt>Saldo${totals.balanceDueDate === null ? "" : `<span class="sub">Até ${e(formatLongDate(totals.balanceDueDate))}</span>`}</dt><dd>${e(formatMoney(totals.balance))}</dd></dl></div></div></section>
${flights}${stays}${days}${services}${options}
<section class="sec" id="informacoes">${sectionHead("Informações", "O que está e não está incluído")}${inex}${conditions}</section>
${renderCredits(payload.imageCredits)}
${status.canAccept ? renderAccept(view) : ""}${view.mode === "public" && status.canAccept ? renderChanges() : ""}${view.mode === "public" && status.accepted ? renderNextSteps(view) : ""}
<p class="hint">Para guardar em PDF use Imprimir &gt; Guardar como PDF.</p>
</main>
<footer class="foot"><div class="wrap"><strong>${e(agency.displayName)}</strong><span>Proposta ${e(quote.number)} · válida até ${e(formatLongDate(quote.validUntil))}</span></div></footer>`;

  return body;
};

export const renderProposalPage = (view: ProposalPageView): string => {
  const { quote, agency } = view.payload;
  const body = renderProposalBody(view);
  return `<!doctype html>
<html lang="pt-PT"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer"><title>${e(quote.title)} · ${e(agency.displayName)}</title><style>${PROPOSAL_STYLE}</style></head><body>${body}</body></html>`;
};

/**
 * The page for a proposal the public site can no longer show (superseded or expired links carry no
 * proposal content). The sentences are the same as the LAN page's banners.
 */
export const renderProposalNotice = (
  kind: "superseded" | "expired" | "unavailable",
  /** For "expired": the day the link expired (YYYY-MM-DD), when known. */
  expiredOn?: string,
): string => {
  const text =
    kind === "unavailable"
      ? PROPOSAL_TEXT.unavailable
      : kind === "expired" && expiredOn !== undefined
        ? PROPOSAL_TEXT.expiredOn(formatLongDate(expiredOn))
        : PROPOSAL_TEXT[kind];
  return `<main class="wrap"><div class="banner info" role="status">${e(text)}</div></main>`;
};
