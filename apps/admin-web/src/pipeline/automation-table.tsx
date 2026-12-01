import { StateMessage, Table, useToast } from "@travelos/design-system";
import type { TableColumn } from "@travelos/design-system";
import type { AdminPipelineEvent } from "@travelos/contracts/admin";
import { useState } from "react";

import { AdminApiError, setAdminPipelineAutomation } from "../api.js";
import { EVENT_LABELS } from "./pipeline-labels.js";

interface StageOption {
  readonly id: string;
  readonly name: string;
  readonly archived: boolean;
}

interface Row {
  readonly event: AdminPipelineEvent;
  readonly stageId: string | null;
}

const EVENTS = Object.keys(EVENT_LABELS) as AdminPipelineEvent[];

/** "Quando… → mover para…": which stage each event moves a request to. Empty means leave it where it is. */
export function AutomationTable({
  stages,
  targets,
  onAuthenticationRequired,
}: {
  readonly stages: readonly StageOption[];
  readonly targets: ReadonlyMap<AdminPipelineEvent, string | null>;
  readonly onAuthenticationRequired: () => void;
}) {
  const { notify } = useToast();
  const [overrides, setOverrides] = useState<ReadonlyMap<AdminPipelineEvent, string | null>>(
    new Map(),
  );
  const [error, setError] = useState<string | null>(null);
  const rows: Row[] = EVENTS.map((event) => ({
    event,
    stageId: overrides.has(event) ? (overrides.get(event) ?? null) : (targets.get(event) ?? null),
  }));

  const change = async (event: AdminPipelineEvent, value: string): Promise<void> => {
    const stageId = value === "" ? null : value;
    const previous = rows.find((row) => row.event === event)?.stageId ?? null;
    setError(null);
    setOverrides((current) => new Map(current).set(event, stageId));
    try {
      await setAdminPipelineAutomation(event, stageId);
      notify("Automatismo guardado.", "success");
    } catch (failure) {
      setOverrides((current) => new Map(current).set(event, previous));
      if (failure instanceof AdminApiError && failure.code === "AUTHENTICATION_REQUIRED") {
        onAuthenticationRequired();
        return;
      }
      setError(
        failure instanceof AdminApiError && failure.reason === "INVALID_STAGE"
          ? "Escolha uma etapa válida."
          : "Não foi possível guardar o automatismo. Tente novamente.",
      );
    }
  };

  const columns: readonly TableColumn<Row>[] = [
    { key: "event", header: "Quando…", cell: (row) => EVENT_LABELS[row.event] },
    {
      key: "stage",
      header: "→ mover para…",
      cell: (row) => (
        <select
          className="ds-control"
          aria-label={`Mover para: ${EVENT_LABELS[row.event]}`}
          value={row.stageId ?? ""}
          onChange={(changeEvent) => void change(row.event, changeEvent.target.value)}
        >
          <option value="">Não mover</option>
          {stages
            .filter((stage) => !stage.archived || stage.id === row.stageId)
            .map((stage) => (
              <option key={stage.id} value={stage.id}>
                {stage.name}
              </option>
            ))}
        </select>
      ),
    },
  ];

  return (
    <>
      {error === null ? null : (
        <StateMessage tone="error" role="alert">
          {error}
        </StateMessage>
      )}
      <Table caption="Automatismos" columns={columns} rows={rows} getRowKey={(row) => row.event} />
    </>
  );
}
