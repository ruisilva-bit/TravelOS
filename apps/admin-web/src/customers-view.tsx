import { ToastProvider } from "@travelos/design-system";

import { CustomerRecord } from "./customer-record.js";
import { CustomersList } from "./customers-list.js";

/** `#/clientes` (list) and `#/clientes/:id` (record). */
export function CustomersView({
  customerId,
  onAuthenticationRequired,
}: {
  readonly customerId: string | null;
  readonly onAuthenticationRequired: () => void;
}) {
  // The toast provider sits above the keyed record so "Clientes fundidos." survives the move to the kept customer.
  return (
    <ToastProvider>
      {customerId === null ? (
        <CustomersList onAuthenticationRequired={onAuthenticationRequired} />
      ) : (
        <CustomerRecord
          key={customerId}
          customerId={customerId}
          onAuthenticationRequired={onAuthenticationRequired}
        />
      )}
    </ToastProvider>
  );
}
