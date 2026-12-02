import type { FormFieldRole, FormFieldType } from "@travelos/contracts/admin";

export const FIELD_TYPE_LABELS: Readonly<Record<FormFieldType, string>> = {
  text: "Texto curto",
  longtext: "Texto longo",
  number: "Número",
  date: "Data",
  daterange: "Intervalo de datas",
  select: "Escolha única",
  multiselect: "Escolha múltipla",
  boolean: "Sim ou não",
  country: "País",
};

export const FIELD_ROLE_LABELS: Readonly<Record<FormFieldRole, string>> = {
  DESTINATION: "Destino",
  TRAVEL_DATES: "Datas da viagem",
  ADULTS: "Adultos",
  CHILDREN: "Crianças",
  BUDGET: "Orçamento indicativo",
  ORIGIN: "Origem ou partida",
};

export const FONT_LABELS = {
  system: "Sistema (moderno)",
  serif: "Com serifa (clássico)",
  rounded: "Arredondado (amigável)",
} as const;

export const FIXED_FIELD_TOOLTIP = "Campo obrigatório do sistema";
export const STALE_MESSAGE = "Este formulário foi alterado noutro lado. Recarregue.";
export const PLACEHOLDER_ORIGIN = "https://<subdomínio>";
