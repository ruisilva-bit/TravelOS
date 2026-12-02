import { ToastProvider } from "@travelos/design-system";

import { FormBuilder } from "./form-builder.js";
import { FormsList } from "./forms-list.js";

/** Routes `#/definicoes/formularios` (list) and `#/definicoes/formularios/<id>` (builder). */
export function FormsView({
  formId,
  onAuthenticationRequired,
}: {
  readonly formId: string | null;
  readonly onAuthenticationRequired: () => void;
}) {
  return (
    <ToastProvider>
      {formId === null ? (
        <FormsList onAuthenticationRequired={onAuthenticationRequired} />
      ) : (
        <FormBuilder
          key={formId}
          formId={formId}
          onAuthenticationRequired={onAuthenticationRequired}
        />
      )}
    </ToastProvider>
  );
}
