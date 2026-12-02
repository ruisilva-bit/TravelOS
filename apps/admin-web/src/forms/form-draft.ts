import {
  FORM_FIXED_FIELD_KEYS,
  FORM_ROLE_FIELD_TYPES,
  FormDraftV1Schema,
  FORM_FIELD_ROLES,
  type FormDraftV1,
  type FormFieldRole,
  type FormFieldType,
  type FormFieldV1,
} from "@travelos/contracts/admin";

export const isFixedField = (key: string): boolean => FORM_FIXED_FIELD_KEYS.includes(key);
export const isChoiceType = (type: FormFieldType): boolean =>
  type === "select" || type === "multiselect";

/** A new free field at the end of the form. Its key is fixed from now on: answers are stored under it. */
export const addField = (
  draft: FormDraftV1,
  type: FormFieldType,
): { readonly draft: FormDraftV1; readonly key: string } => {
  const used = new Set(draft.fields.map((field) => field.key));
  let number = draft.fields.length - 3;
  while (used.has(`campo_${String(number)}`)) number += 1;
  const key = `campo_${String(number)}`;
  const field: FormFieldV1 = {
    key,
    label: "Novo campo",
    type,
    required: false,
    ...(isChoiceType(type) ? { options: ["Opção 1", "Opção 2"] } : {}),
  };
  return { draft: { ...draft, fields: [...draft.fields, field] }, key };
};

export const removeField = (draft: FormDraftV1, key: string): FormDraftV1 =>
  isFixedField(key) ? draft : { ...draft, fields: draft.fields.filter((f) => f.key !== key) };

/** Moves a free field to another position. Fixed fields never move and nothing moves onto them. */
export const moveField = (draft: FormDraftV1, from: number, to: number): FormDraftV1 => {
  const source = draft.fields[from];
  const target = draft.fields[to];
  if (source === undefined || target === undefined || from === to) return draft;
  if (isFixedField(source.key) || isFixedField(target.key)) return draft;
  const fields = [...draft.fields];
  fields.splice(from, 1);
  fields.splice(to, 0, source);
  return { ...draft, fields };
};

/** Applies a change to one field. An empty help text or a "no role" choice removes the property. */
export const updateField = (
  draft: FormDraftV1,
  key: string,
  patch: { readonly label?: string; readonly help?: string; readonly required?: boolean } & {
    readonly options?: readonly string[];
    readonly role?: FormFieldRole | null;
  },
): FormDraftV1 => ({
  ...draft,
  fields: draft.fields.map((field) => {
    if (field.key !== key) return field;
    const next: Record<string, unknown> = { ...field };
    if (patch.label !== undefined) next["label"] = patch.label;
    if (patch.required !== undefined) next["required"] = patch.required;
    if (patch.help !== undefined) {
      if (patch.help.trim() === "") delete next["help"];
      else next["help"] = patch.help;
    }
    if (patch.options !== undefined) next["options"] = [...patch.options];
    if (patch.role !== undefined) {
      if (patch.role === null) delete next["role"];
      else next["role"] = patch.role;
    }
    return next as FormFieldV1;
  }),
});

/** Roles this field may take: they fit its type and no other field has them. */
export const availableRoles = (
  field: FormFieldV1,
  fields: readonly FormFieldV1[],
): readonly FormFieldRole[] => {
  if (isFixedField(field.key)) return [];
  const taken = new Set(fields.filter((f) => f.key !== field.key).map((f) => f.role));
  return FORM_FIELD_ROLES.filter(
    (role) => FORM_ROLE_FIELD_TYPES[role].includes(field.type) && !taken.has(role),
  );
};

/** Plain pt-PT problems that stop a save, so the agent sees them before the server does. */
export const draftProblems = (draft: FormDraftV1): string[] => {
  const problems: string[] = [];
  if (draft.title.trim() === "") problems.push("Escreva o título do formulário.");
  if (draft.thankYou.trim() === "") problems.push("Escreva a mensagem de agradecimento.");
  if (draft.consentText.trim() === "") problems.push("Escreva o texto do consentimento.");
  draft.fields.forEach((field, index) => {
    const name = field.label.trim() === "" ? `n.º ${String(index + 1)}` : `«${field.label}»`;
    if (field.label.trim() === "") problems.push(`O campo ${name} precisa de um nome.`);
    if (!isChoiceType(field.type)) return;
    const options = field.options ?? [];
    if (options.length === 0) problems.push(`O campo ${name} precisa de pelo menos uma opção.`);
    else if (options.length > 30) problems.push(`O campo ${name} aceita no máximo 30 opções.`);
    else if (new Set(options).size !== options.length) {
      problems.push(`O campo ${name} tem opções repetidas.`);
    }
  });
  if (problems.length === 0 && !FormDraftV1Schema.safeParse(draft).success) {
    problems.push("Há campos por corrigir. Confirme os textos e as opções.");
  }
  return problems;
};

/** The form's address in the embed snippet. */
export const embedSnippet = (slug: string, origin: string): string =>
  `<div data-travelos-form="${slug}"></div><script src="${origin}/widget.js" async></script>`;
