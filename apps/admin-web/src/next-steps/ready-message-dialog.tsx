import {
  Button,
  ButtonLink,
  Dialog,
  StateMessage,
  TextArea,
  useToast,
} from "@travelos/design-system";
import { useState } from "react";

import { withMessageText } from "../quote-format.js";

export interface ReadyMessage {
  readonly text: string;
  readonly mailtoUrl: string;
  readonly whatsappUrl: string;
}

/** Ready-to-send message: edit, copy, or open the email / WhatsApp app. Needs a ToastProvider. */
export function ReadyMessageDialog({
  title,
  description,
  message,
  hint,
  onClose,
}: {
  readonly title: string;
  readonly description?: string;
  readonly message: ReadyMessage;
  /** Shown above the text, for example a missing IBAN. */
  readonly hint?: string | null;
  readonly onClose: () => void;
}) {
  const { notify } = useToast();
  const [text, setText] = useState(message.text);

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      notify("Mensagem copiada.", "success");
    } catch {
      notify("Não foi possível copiar. Selecione o texto e copie manualmente.", "danger");
    }
  };

  return (
    <Dialog
      open
      title={title}
      description={description}
      confirmLabel="Concluir"
      cancelLabel="Fechar"
      onClose={onClose}
      onConfirm={onClose}
    >
      {hint ? <StateMessage>{hint}</StateMessage> : null}
      <div className="q-send">
        <TextArea
          label="Mensagem"
          hint="Pode editar o texto antes de copiar ou enviar."
          rows={10}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <div className="q-send__actions">
          <Button onClick={() => void copy()}>Copiar mensagem</Button>
          <ButtonLink href={withMessageText(message.mailtoUrl, "body", text)}>
            Enviar por email
          </ButtonLink>
          <ButtonLink
            href={withMessageText(message.whatsappUrl, "text", text)}
            target="_blank"
            rel="noopener noreferrer"
          >
            Enviar por WhatsApp
          </ButtonLink>
        </div>
      </div>
    </Dialog>
  );
}
