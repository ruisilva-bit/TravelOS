import type { AdminCustomerDetailV1Response } from "@travelos/contracts/admin";
import { Button, useToast } from "@travelos/design-system";
import { useState } from "react";

import { dismissAdminDuplicate } from "./api.js";
import { crmErrorMessage, isAuthenticationRequired } from "./crm-shared.js";
import { CustomerMergeDialog } from "./customer-merge-dialog.js";

type Customer = AdminCustomerDetailV1Response;

/** "Possível duplicado" notice with a merge or keep-separate choice per candidate. */
export function CustomerDuplicates({
  customer,
  onChanged,
  onMerged,
  onAuthenticationRequired,
}: {
  readonly customer: Customer;
  readonly onChanged: () => void;
  readonly onMerged: (kept: Customer) => void;
  readonly onAuthenticationRequired: () => void;
}) {
  const { notify } = useToast();
  const [merging, setMerging] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (customer.duplicateCandidates.length === 0) return null;

  const dismiss = async (candidateId: string): Promise<void> => {
    setBusyId(candidateId);
    setError(null);
    try {
      await dismissAdminDuplicate(customer.id, candidateId);
      notify("Marcado como cliente diferente.", "success");
      onChanged();
    } catch (failure) {
      if (isAuthenticationRequired(failure)) return onAuthenticationRequired();
      setError(crmErrorMessage(failure));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <section className="merge-notice" aria-label="Possível duplicado">
        <h2 className="merge-notice__title">Possível duplicado</h2>
        {error === null ? null : <p role="alert">{error}</p>}
        <ul className="duplicate-list">
          {customer.duplicateCandidates.map((candidate) => (
            <li key={candidate.customerId} className="duplicate-list__item">
              <a href={`#/clientes/${encodeURIComponent(candidate.customerId)}`}>
                {candidate.displayName}
              </a>
              <span className="duplicate-list__actions">
                <Button onClick={() => setMerging(candidate.customerId)}>
                  Fundir com este cliente…
                </Button>
                <Button
                  variant="secondary"
                  disabled={busyId === candidate.customerId}
                  onClick={() => void dismiss(candidate.customerId)}
                >
                  Manter separado
                </Button>
              </span>
            </li>
          ))}
        </ul>
      </section>
      {merging === null ? null : (
        <CustomerMergeDialog
          current={customer}
          candidateId={merging}
          onClose={() => setMerging(null)}
          onMerged={(kept) => {
            setMerging(null);
            notify("Clientes fundidos.", "success");
            onMerged(kept);
          }}
          onAuthenticationRequired={onAuthenticationRequired}
        />
      )}
    </>
  );
}
