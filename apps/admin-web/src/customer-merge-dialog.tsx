import type { AdminCustomerDetailV1Response } from "@travelos/contracts/admin";
import { Dialog, StateMessage } from "@travelos/design-system";
import { useEffect, useState } from "react";

import { AdminApiError, getAdminCustomer, mergeAdminCustomers } from "./api.js";
import { isAuthenticationRequired } from "./crm-shared.js";
import { formatDate } from "./format.js";

type Customer = AdminCustomerDetailV1Response;

export const MERGE_STALE_MESSAGE =
  "Um dos clientes foi alterado entretanto. Atualize e tente de novo.";
export const MERGE_PRIMARY_MESSAGE =
  "Não foi possível fundir assim: o cliente a arquivar tem viajantes principais em viagens. Experimente manter o outro cliente.";
export const MERGE_SAME_MESSAGE = "Escolha dois clientes diferentes.";

const mergeErrorMessage = (failure: unknown): string => {
  if (failure instanceof AdminApiError) {
    if (failure.reason === "ALREADY_MERGED" || failure.reason === "optimistic_conflict")
      return MERGE_STALE_MESSAGE;
    if (failure.reason === "PRIMARY_CONFLICT") return MERGE_PRIMARY_MESSAGE;
    if (failure.reason === "SAME_CUSTOMER") return MERGE_SAME_MESSAGE;
    if (failure.status === 409) return MERGE_STALE_MESSAGE;
  }
  return "Não foi possível fundir os clientes. Tente novamente.";
};

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function Option({
  customer,
  checked,
  current,
  onSelect,
}: {
  readonly customer: Customer | null;
  readonly checked: boolean;
  readonly current: boolean;
  readonly onSelect: () => void;
}) {
  if (customer === null) return <p className="merge-option merge-option--loading">A carregar…</p>;
  return (
    <label className={`merge-option${checked ? " merge-option--checked" : ""}`}>
      <input
        type="radio"
        name="merge-keep"
        checked={checked}
        onChange={onSelect}
        aria-label={`Manter ${customer.displayName}`}
      />
      <span className="merge-option__body">
        <strong>{customer.displayName}</strong>
        {current ? <span className="merge-option__badge">Cliente aberto</span> : null}
        <span>
          {count(customer.people.length, "pessoa", "pessoas")} ·{" "}
          {count(customer.leads.length, "pedido", "pedidos")} ·{" "}
          {count(customer.trips.length, "viagem", "viagens")}
        </span>
        <span>Criado em {formatDate(customer.createdAt)}</span>
      </span>
    </label>
  );
}

export interface CustomerMergeDialogProps {
  readonly current: Customer;
  readonly candidateId: string;
  readonly onClose: () => void;
  /** The merge worked; `kept` is the customer that stays. */
  readonly onMerged: (kept: Customer) => void;
  readonly onAuthenticationRequired: () => void;
}

/** "Fundir com este cliente…": choose which of two customers to keep, then merge. */
export function CustomerMergeDialog({
  current,
  candidateId,
  onClose,
  onMerged,
  onAuthenticationRequired,
}: CustomerMergeDialogProps) {
  const [candidate, setCandidate] = useState<Customer | null>(null);
  const [keepId, setKeepId] = useState(current.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void getAdminCustomer(candidateId).then(
      (loaded) => {
        if (!live) return;
        setCandidate(loaded);
        // Default: keep the older record (the new one is the tagged duplicate).
        setKeepId(loaded.createdAt < current.createdAt ? loaded.id : current.id);
      },
      (failure: unknown) => {
        if (!live) return;
        if (isAuthenticationRequired(failure)) onAuthenticationRequired();
        else setError("Não foi possível carregar o outro cliente. Tente novamente.");
      },
    );
    return () => {
      live = false;
    };
  }, [candidateId, current.createdAt, onAuthenticationRequired]);

  const confirm = async (): Promise<void> => {
    if (candidate === null) return;
    const keep = keepId === candidate.id ? candidate : current;
    const other = keep === candidate ? current : candidate;
    setBusy(true);
    setError(null);
    try {
      const kept = await mergeAdminCustomers(keep.id, {
        mergeCustomerId: other.id,
        expectedKeepLockVersion: keep.lockVersion,
        expectedMergeLockVersion: other.lockVersion,
      });
      onMerged(kept);
    } catch (failure) {
      if (isAuthenticationRequired(failure)) return onAuthenticationRequired();
      setError(mergeErrorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title="Fundir clientes"
      description="Escolha o cliente que fica. Os pedidos, orçamentos, viagens e pessoas do outro cliente passam para este. O outro cliente fica arquivado — nada é apagado."
      confirmLabel="Fundir clientes"
      busy={busy || candidate === null}
      onClose={onClose}
      onConfirm={() => void confirm()}
    >
      {error === null ? null : (
        <StateMessage tone="error" role="alert">
          {error}
        </StateMessage>
      )}
      <div className="merge-options" role="radiogroup" aria-label="Cliente a manter">
        <Option
          customer={current}
          checked={keepId === current.id}
          current
          onSelect={() => setKeepId(current.id)}
        />
        <Option
          customer={candidate}
          checked={candidate !== null && keepId === candidate.id}
          current={false}
          onSelect={() => candidate !== null && setKeepId(candidate.id)}
        />
      </div>
    </Dialog>
  );
}
