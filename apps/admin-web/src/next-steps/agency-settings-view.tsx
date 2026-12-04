import {
  Button,
  PageHeader,
  StateMessage,
  TextArea,
  TextField,
  ToastProvider,
  useToast,
  EmptyState,
} from "@travelos/design-system";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";

import { AdminApiError, getAdminAgencyProfile, updateAdminAgencyProfile } from "../api.js";
import type { getAdminAgencyProfile as GetProfile } from "../api.js";
import { useHasPermission } from "../permissions.js";
import { GatewayStatusCard } from "./gateway-status-card.js";
import { compactIban, ibanProblem } from "./iban.js";

type Profile = Awaited<ReturnType<typeof GetProfile>>;

export const SETTINGS_DENIED_MESSAGE = "Não tem permissão para alterar as definições da agência.";
export const SETTINGS_STALE_MESSAGE =
  "As definições foram alteradas por outra pessoa. Recarregue a página e tente de novo.";

const saveError = (error: unknown): string => {
  if (error instanceof AdminApiError) {
    if (error.code === "ACCESS_DENIED") return SETTINGS_DENIED_MESSAGE;
    if (error.code === "CONFLICT") return SETTINGS_STALE_MESSAGE;
    if (error.code === "INVALID_REQUEST") {
      return error.reason !== null && /IBAN/iu.test(error.reason)
        ? "O IBAN não é válido. Confirme os números e tente de novo."
        : "Verifique os dados: o email, o site (começa por https://) e o IBAN têm de estar corretos.";
    }
    if (error.code === "NETWORK_FAILURE" || error.code === "UNAVAILABLE") return error.message;
  }
  return "Não foi possível guardar. Tente novamente.";
};

const orNull = (value: string): string | null => (value.trim() === "" ? null : value.trim());

function AgencyForm({
  profile,
  onSaved,
  onAuthenticationRequired,
}: {
  readonly profile: Profile;
  readonly onSaved: (profile: Profile) => void;
  readonly onAuthenticationRequired: () => void;
}) {
  const { notify } = useToast();
  const [values, setValues] = useState({
    displayName: profile.displayName,
    email: profile.email ?? "",
    phone: profile.phone ?? "",
    website: profile.website ?? "",
    iban: profile.iban ?? "",
    paymentInstructions: profile.paymentInstructions ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canEdit = useHasPermission("agency.manage_settings");
  const [deniedBySave, setDeniedBySave] = useState(false);
  const readOnly = canEdit === false || deniedBySave;
  const [touched, setTouched] = useState(false);
  const set = (key: keyof typeof values) => (value: string) =>
    setValues((current) => ({ ...current, [key]: value }));

  const ibanError = touched ? ibanProblem(values.iban) : null;

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setTouched(true);
    if (ibanProblem(values.iban) !== null || values.displayName.trim() === "") return;
    setBusy(true);
    setError(null);
    try {
      const saved = await updateAdminAgencyProfile({
        expectedLockVersion: profile.lockVersion,
        displayName: values.displayName.trim(),
        email: orNull(values.email),
        phone: orNull(values.phone),
        website: orNull(values.website),
        iban: values.iban.trim() === "" ? null : compactIban(values.iban),
        paymentInstructions: orNull(values.paymentInstructions),
      });
      onSaved(saved);
      notify("Definições da agência guardadas.", "success");
    } catch (failure) {
      if (failure instanceof AdminApiError && failure.code === "AUTHENTICATION_REQUIRED") {
        onAuthenticationRequired();
      }
      if (failure instanceof AdminApiError && failure.code === "ACCESS_DENIED")
        setDeniedBySave(true);
      setError(saveError(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="admin-form"
      aria-labelledby="agency-form-heading"
      aria-busy={busy}
      onSubmit={(e) => void submit(e)}
    >
      <div>
        <h2 id="agency-form-heading">Agência</h2>
        <p className="admin-form__hint">
          Estes dados aparecem nas mensagens ao cliente (email, telefone, IBAN e instruções de
          pagamento).
        </p>
      </div>
      {error === null ? null : (
        <StateMessage tone="error" role="alert">
          {error}
        </StateMessage>
      )}
      {readOnly ? (
        <StateMessage>
          Só pode consultar estes dados: não tem permissão para os alterar.
        </StateMessage>
      ) : null}
      <div className="admin-form__grid">
        <TextField
          label="Nome"
          required
          maxLength={120}
          readOnly={readOnly}
          value={values.displayName}
          onChange={(e) => set("displayName")(e.target.value)}
        />
        <TextField
          label="Email"
          type="email"
          maxLength={254}
          readOnly={readOnly}
          value={values.email}
          onChange={(e) => set("email")(e.target.value)}
        />
        <TextField
          label="Telefone"
          maxLength={40}
          readOnly={readOnly}
          value={values.phone}
          onChange={(e) => set("phone")(e.target.value)}
        />
        <TextField
          label="Site"
          maxLength={300}
          placeholder="https://"
          readOnly={readOnly}
          value={values.website}
          onChange={(e) => set("website")(e.target.value)}
        />
        <TextField
          label="IBAN"
          maxLength={60}
          spellCheck={false}
          autoComplete="off"
          readOnly={readOnly}
          value={values.iban}
          error={ibanError ?? undefined}
          hint="Os espaços são ignorados."
          onChange={(e) => set("iban")(e.target.value)}
        />
      </div>
      <TextArea
        label="Instruções de pagamento"
        hint="Texto livre que acompanha o IBAN na mensagem (por exemplo, o que escrever na descrição da transferência)."
        rows={4}
        maxLength={1000}
        readOnly={readOnly}
        value={values.paymentInstructions}
        onChange={(e) => set("paymentInstructions")(e.target.value)}
      />
      {readOnly ? null : (
        <div className="admin-form__actions">
          <Button variant="primary" type="submit" loading={busy}>
            Guardar
          </Button>
        </div>
      )}
    </form>
  );
}

/** `#/definicoes`: agency data and the website sync state. */
export function AgencySettingsView({
  onAuthenticationRequired,
}: {
  readonly onAuthenticationRequired: () => void;
}) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [state, setState] = useState<"loading" | "denied" | "error" | "ready">("loading");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let current = true;
    void getAdminAgencyProfile().then(
      (loaded) => {
        if (!current) return;
        setProfile(loaded);
        setState("ready");
      },
      (failure: unknown) => {
        if (!current) return;
        if (failure instanceof AdminApiError && failure.code === "AUTHENTICATION_REQUIRED") {
          onAuthenticationRequired();
        }
        setState(
          failure instanceof AdminApiError && failure.code === "ACCESS_DENIED" ? "denied" : "error",
        );
      },
    );
    return () => {
      current = false;
    };
  }, [reloadKey, onAuthenticationRequired]);

  return (
    <ToastProvider>
      <PageHeader
        title="Definições"
        description="Dados da agência e estado da ligação ao site."
        actions={
          <>
            <a className="ds-button ds-button--ghost" href="#/definicoes/catalogo">
              Catálogo
            </a>
            <a className="ds-button ds-button--ghost" href="#/definicoes/formularios">
              Formulários de pedido
            </a>
            <a className="ds-button ds-button--ghost" href="#/definicoes/etapas">
              Definições das etapas
            </a>
          </>
        }
      />
      {state === "loading" ? <StateMessage role="status">A carregar…</StateMessage> : null}
      {state === "denied" ? (
        <EmptyState
          tone="error"
          headingLevel={2}
          title="Acesso não autorizado"
          description="Não tem permissão para consultar as definições da agência."
        />
      ) : null}
      {state === "error" ? (
        <StateMessage
          tone="error"
          role="alert"
          action={
            <Button
              onClick={() => {
                setState("loading");
                setReloadKey((key) => key + 1);
              }}
            >
              Tentar novamente
            </Button>
          }
        >
          Não foi possível carregar as definições.
        </StateMessage>
      ) : null}
      {state === "ready" && profile !== null ? (
        <AgencyForm
          key={profile.lockVersion}
          profile={profile}
          onSaved={setProfile}
          onAuthenticationRequired={onAuthenticationRequired}
        />
      ) : null}
      <div className="ns-settings-card">
        <GatewayStatusCard onAuthenticationRequired={onAuthenticationRequired} />
      </div>
    </ToastProvider>
  );
}
