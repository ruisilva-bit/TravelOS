import { Dialog, Select, StateMessage, TextField } from "@travelos/design-system";
import type { AdminPipelineStageType } from "@travelos/contracts/admin";
import { useState } from "react";

import type { listAdminPipelineStages } from "../api.js";
import { STAGE_TYPE_LABELS, STAGE_TYPES } from "./pipeline-labels.js";

type Stage = Awaited<ReturnType<typeof listAdminPipelineStages>>["stages"][number];

export function StageEditDialog({
  stage,
  busy,
  error,
  onClose,
  onSave,
}: {
  readonly stage: Stage;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onSave: (patch: Partial<Stage>) => Promise<boolean>;
}) {
  const [name, setName] = useState(stage.name);
  const [color, setColor] = useState(stage.color);
  const [type, setType] = useState<AdminPipelineStageType>(stage.type);
  const [nameError, setNameError] = useState<string | null>(null);
  return (
    <Dialog
      open
      title="Editar etapa"
      confirmLabel="Guardar"
      busy={busy}
      onClose={onClose}
      onConfirm={() => {
        if (name.trim() === "") {
          setNameError("Indique o nome da etapa.");
          return;
        }
        setNameError(null);
        void onSave({ name: name.trim(), color, type });
      }}
    >
      {error === null ? null : (
        <StateMessage tone="error" role="alert">
          {error}
        </StateMessage>
      )}
      <TextField
        label="Nome"
        maxLength={60}
        value={name}
        onChange={(e) => setName(e.target.value)}
        error={nameError}
      />
      <TextField
        label="Cor"
        type="color"
        value={color}
        onChange={(e) => setColor(e.target.value)}
      />
      <Select
        label="Tipo"
        value={type}
        onChange={(e) => setType(e.target.value as AdminPipelineStageType)}
      >
        {STAGE_TYPES.map((value) => (
          <option key={value} value={value}>
            {STAGE_TYPE_LABELS[value]}
          </option>
        ))}
      </Select>
    </Dialog>
  );
}
