import type {
  AdminPipelineBoardV1Response,
  AdminPipelineEvent,
  AdminPipelineStageType,
} from "@travelos/contracts/admin";

export type BoardStage = AdminPipelineBoardV1Response["stages"][number];
export type BoardCard = BoardStage["cards"][number];

export const STALE_BOARD_MESSAGE =
  "Este pedido foi alterado por outra pessoa. O quadro foi atualizado.";
export const STAGE_IN_USE_MESSAGE = "Esta etapa tem pedidos ou é usada por uma automação.";

export const TAG_LABELS: Record<string, string> = {
  REVIEW: "Rever",
  POSSIBLE_DUPLICATE: "Possível duplicado",
  FOLLOW_UP_DUE: "Contactar cliente",
};

export const TAG_ORDER: readonly string[] = ["REVIEW", "POSSIBLE_DUPLICATE", "FOLLOW_UP_DUE"];

export const STAGE_TYPE_LABELS: Record<AdminPipelineStageType, string> = {
  NOVO: "Novo",
  EM_TRABALHO: "Em trabalho",
  A_ESPERA_CLIENTE: "À espera do cliente",
  GANHO: "Ganho",
  PERDIDO: "Perdido",
  EM_OPERACAO: "Em operação",
  CONCLUIDO: "Concluído",
};

export const STAGE_TYPES = Object.keys(STAGE_TYPE_LABELS) as AdminPipelineStageType[];

export const EVENT_LABELS: Record<AdminPipelineEvent, string> = {
  REQUEST_IMPORTED: "Quando entra um novo pedido",
  QUOTE_CREATED: "Quando é criada uma proposta",
  QUOTE_SENT: "Quando a proposta é enviada",
  CUSTOMER_REQUESTED_CHANGES: "Quando o cliente pede alterações",
  CUSTOMER_ACCEPTED: "Quando o cliente aceita a proposta",
  QUOTE_EXPIRED: "Quando a proposta expira",
  MARKED_LOST: "Quando o pedido é marcado como perdido",
  READY_FOR_BOOKING: "Quando fica pronto para reservar",
  RESERVATIONS_CONFIRMED: "Quando as reservas são confirmadas",
  TRIP_DOCS_PUBLISHED: "Quando os documentos da viagem são publicados",
  TRIP_STARTED: "Quando a viagem começa",
  TRIP_ENDED: "Quando a viagem termina",
};

export const daysInStageText = (days: number): string =>
  days === 0 ? "Hoje na etapa" : days === 1 ? "1 dia na etapa" : `${String(days)} dias na etapa`;
