import type { OpaqueId } from "../../../shared-kernel/opaque-id.js";

/**
 * A configurable request form. The draft is an opaque JSON object here: the route validates it with the
 * FormDraftV1 contract before it reaches this module, and the database stores it as jsonb.
 */
export type RequestFormDraft = Readonly<Record<string, unknown>>;

export interface RequestFormSummary {
  readonly formId: OpaqueId;
  readonly slug: string;
  readonly title: string;
  readonly isAccepting: boolean;
  readonly latestVersion: number;
  readonly lockVersion: bigint;
  readonly updatedAt: Date;
}

export interface RequestFormPublishedVersion {
  readonly version: number;
  readonly publishedAt: Date;
  readonly definition: Readonly<Record<string, unknown>>;
}

export interface RequestFormDetail {
  readonly formId: OpaqueId;
  readonly slug: string;
  readonly isAccepting: boolean;
  readonly latestVersion: number;
  readonly lockVersion: bigint;
  readonly draft: RequestFormDraft;
  readonly publishedVersion: RequestFormPublishedVersion | null;
}

export const REQUEST_FORM_SLUG = /^[a-z0-9-]{3,40}$/u;
