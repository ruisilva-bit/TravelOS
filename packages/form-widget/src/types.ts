import type { AnswerIssue, FormAnswerFieldType, NormalizedAnswer } from "./form-answers.js";

/** One question of a form, as the renderer needs it. Structurally compatible with FormFieldV1. */
export interface RenderField {
  readonly key: string;
  readonly label: string;
  readonly help?: string | undefined;
  readonly type: FormAnswerFieldType;
  readonly required: boolean;
  readonly options?: readonly string[] | undefined;
  readonly role?: string | undefined;
}

export type RenderFont = "system" | "serif" | "rounded";

export interface RenderStyle {
  readonly primary: string;
  readonly font: RenderFont;
  readonly radius: number;
}

/** A published definition or a draft: the renderer needs neither the form id nor the version. */
export interface RenderDefinition {
  readonly title: string;
  readonly intro?: string | undefined;
  readonly thankYou: string;
  readonly consentText: string;
  readonly style: RenderStyle;
  readonly fields: readonly RenderField[];
}

export type SubmitResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      /** Shown above the button. A plain pt-PT sentence. */
      readonly message?: string | undefined;
      /** Problems the server found, shown next to the fields. */
      readonly issues?: readonly AnswerIssue[] | undefined;
    };

export interface RenderOptions {
  /** "preview" draws the form with the submit button disabled; "live" sends. */
  readonly mode: "preview" | "live";
  /** Called with the validated, normalized answers. Without it a live form just shows the thank-you. */
  readonly onSubmit?:
    ((answers: Record<string, NormalizedAnswer>) => Promise<SubmitResult>) | undefined;
}

export interface RenderedForm {
  destroy(): void;
}
