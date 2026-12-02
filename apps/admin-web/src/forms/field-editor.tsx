import { CheckboxField, Select, TextArea, TextField } from "@travelos/design-system";
import type { FormDraftV1, FormFieldRole, FormFieldV1 } from "@travelos/contracts/admin";
import { useState } from "react";

import { availableRoles, isChoiceType, isFixedField, updateField } from "./form-draft.js";
import { FIELD_ROLE_LABELS, FIELD_TYPE_LABELS } from "./form-labels.js";

const parseOptions = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** The settings of one field: name, help, required, options and role. Its type and key stay as created. */
export function FieldEditor({
  field,
  draft,
  onChange,
}: {
  readonly field: FormFieldV1;
  readonly draft: FormDraftV1;
  readonly onChange: (draft: FormDraftV1) => void;
}) {
  const fixed = isFixedField(field.key);
  const [optionsText, setOptionsText] = useState((field.options ?? []).join("\n"));
  const roles = availableRoles(field, draft.fields);
  const edit = (patch: Parameters<typeof updateField>[2]): void =>
    onChange(updateField(draft, field.key, patch));

  return (
    <div className="fb-editor">
      <TextField
        label="Pergunta"
        maxLength={120}
        value={field.label}
        error={field.label.trim() === "" ? "Escreva a pergunta." : undefined}
        onChange={(event) => edit({ label: event.target.value })}
      />
      <TextField
        label="Texto de ajuda (opcional)"
        maxLength={300}
        value={field.help ?? ""}
        onChange={(event) => edit({ help: event.target.value })}
      />
      <p className="fb-editor__type">
        Tipo: <strong>{FIELD_TYPE_LABELS[field.type]}</strong>
      </p>
      {fixed ? null : (
        <CheckboxField
          label="Resposta obrigatória"
          checked={field.required}
          onChange={(event) => edit({ required: event.target.checked })}
        />
      )}
      {isChoiceType(field.type) ? (
        <TextArea
          label="Opções"
          hint="Uma opção por linha, de 1 a 30."
          rows={5}
          value={optionsText}
          onChange={(event) => {
            setOptionsText(event.target.value);
            edit({ options: parseOptions(event.target.value) });
          }}
        />
      ) : null}
      {fixed ? null : (
        <Select
          label="Papel do campo"
          hint="Faz a resposta alimentar o pedido e o orçamento. Cada papel só pode ser usado uma vez."
          value={field.role ?? ""}
          onChange={(event) =>
            edit({ role: event.target.value === "" ? null : (event.target.value as FormFieldRole) })
          }
        >
          <option value="">Nenhum</option>
          {roles.map((role) => (
            <option key={role} value={role}>
              {FIELD_ROLE_LABELS[role]}
            </option>
          ))}
          {field.role !== undefined && !roles.includes(field.role) ? (
            <option value={field.role}>{FIELD_ROLE_LABELS[field.role]}</option>
          ) : null}
        </Select>
      )}
    </div>
  );
}
