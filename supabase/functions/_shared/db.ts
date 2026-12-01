// Storage port of the exchange handlers. The SQL behind it lives in exchange-db.ts; tests and the
// Deno entrypoints provide the database connection.

export type EventKind = "ACCEPT" | "REQUEST_CHANGES" | "TRAVELLER_DATA";
export type DocumentKind = "QUOTE" | "TRIP_DOCS";

export interface FormDefinitionRecord {
  readonly slug: string;
  readonly version: number;
  readonly definition: unknown;
}

export interface DocumentRecord {
  readonly tokenHash: Uint8Array;
  readonly kind: DocumentKind;
  readonly payload: unknown;
  readonly latest: boolean;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly acceptedAt: Date | null;
}

export interface SubmissionRecord {
  readonly id: string;
  readonly slug: string;
  readonly version: number;
  readonly answers: Record<string, unknown>;
  readonly ipHash: string;
  readonly createdAt: Date;
}

export interface EventRecord {
  readonly id: string;
  readonly tokenHash: Uint8Array;
  readonly kind: EventKind;
  readonly payload: Record<string, unknown>;
  readonly clickedAt: Date;
}

export interface UploadRecord {
  readonly id: string;
  readonly tokenHash: Uint8Array;
  readonly travellerIndex: number;
  readonly filename: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
  readonly createdAt: Date;
}

export interface PublishedFileRecord {
  readonly filename: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export interface ExchangeDb {
  getFormDefinition(slug: string): Promise<FormDefinitionRecord | null>;
  countRateEvents(ipHash: string, bucket: string, since: Date): Promise<number>;
  recordRateEvent(ipHash: string, bucket: string, createdAt: Date): Promise<void>;
  insertSubmission(row: SubmissionRecord): Promise<void>;
  countEvents(tokenHash: Uint8Array): Promise<number>;
  countUploads(tokenHash: Uint8Array): Promise<number>;
  getDocument(tokenHash: Uint8Array): Promise<DocumentRecord | null>;
  /**
   * Stores the event in one statement. ACCEPT also sets accepted_at, and every kind is refused unless the
   * document is still open at clickedAt. Returns false when refused, so a second accept stores nothing.
   */
  insertEvent(row: EventRecord): Promise<boolean>;
  getUploadedBytes(tokenHash: Uint8Array): Promise<number>;
  /** Stores the upload only if the document is an accepted, open QUOTE and the total stays within the cap. */
  insertUpload(row: UploadRecord, totalCapBytes: number): Promise<boolean>;
  getPublishedFile(tokenHash: Uint8Array, fileId: string): Promise<PublishedFileRecord | null>;
}
