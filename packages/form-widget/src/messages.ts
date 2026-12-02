/** Every visible sentence of the widget, in pt-PT. */
export const TEXT = {
  submit: "Enviar pedido",
  submitting: "A enviar…",
  previewNote: "Pré-visualização — o envio está desativado.",
  choose: "Escolha…",
  from: "De",
  to: "Até",
  required: "obrigatório",
  summary: "Corrija os campos assinalados.",
  sendFailed: "Não foi possível enviar o pedido. Tente novamente.",
} as const;

const ISSUE_TEXT: Readonly<Record<string, string>> = {
  required: "Este campo é obrigatório.",
  invalid_email: "Indique um email válido.",
  invalid_phone: "Indique um telefone válido, por exemplo +351 912 345 678.",
  too_long: "O texto é demasiado longo.",
  invalid_type: "Este valor não é válido.",
  invalid_number: "Indique um número inteiro igual ou superior a zero.",
  invalid_date: "Indique uma data válida.",
  invalid_daterange: "Indique as duas datas; a data final não pode ser anterior à inicial.",
  invalid_option: "Escolha uma das opções.",
  invalid_boolean: "Este valor não é válido.",
  consent_required: "Tem de aceitar para poder enviar o pedido.",
  invalid_country: "Escolha um país da lista.",
  contact_required: "Indique pelo menos o email ou o telefone.",
};

export const issueMessage = (code: string): string => ISSUE_TEXT[code] ?? "Verifique este campo.";
