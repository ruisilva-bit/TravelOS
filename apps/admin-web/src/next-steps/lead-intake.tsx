import { formatCalendarDate } from "../format.js";
import type { AdminLeadPipelineV1 } from "@travelos/contracts/admin";

const channelLabel: Record<string, string> = { WEBSITE: "Site", STAFF: "Equipa" };

const travellersText = (adults: number | null, children: number | null): string | null => {
  const parts = [
    adults === null ? null : `${String(adults)} ${adults === 1 ? "adulto" : "adultos"}`,
    children === null || children === 0
      ? null
      : `${String(children)} ${children === 1 ? "criança" : "crianças"}`,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join(", ");
};

/** Compact block with what the customer asked for and, for website requests, the form answers. */
export function LeadIntake({ pipeline }: { readonly pipeline: AdminLeadPipelineV1 }) {
  const dates =
    pipeline.travelStartDate !== null && pipeline.travelEndDate !== null
      ? `${formatCalendarDate(pipeline.travelStartDate)} – ${formatCalendarDate(pipeline.travelEndDate)}`
      : null;
  const facts: readonly (readonly [string, string | null])[] = [
    ["Canal", channelLabel[pipeline.intakeChannel] ?? pipeline.intakeChannel],
    ["Destino", pipeline.destination],
    ["Datas", dates],
    ["Viajantes", travellersText(pipeline.adultCount, pipeline.childCount)],
  ];
  const visible = facts.filter((fact): fact is readonly [string, string] => fact[1] !== null);
  const questions = pipeline.formAnswers?.questions ?? [];
  return (
    <section className="ns-intake" aria-label="Pedido do cliente">
      <dl className="lead-facts">
        {visible.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {questions.length === 0 ? null : (
        <details className="ns-answers">
          <summary>{`Respostas do formulário${pipeline.formAnswers?.formTitle ? ` · ${pipeline.formAnswers.formTitle}` : ""}`}</summary>
          <dl className="lead-facts">
            {questions.map((question, index) => (
              <div key={`${String(index)}-${question.label}`}>
                <dt>{question.label}</dt>
                <dd>{question.value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </section>
  );
}
