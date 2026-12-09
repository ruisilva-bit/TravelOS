import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";

import { CredentialReferenceIdSchema, type CredentialReferenceId } from "./credential-reference.js";

const credentialReferencePrefix = "systemd-credential:";

export interface SystemdCredentialReadOptions {
  /** Test-only override. Production resolves only the systemd-injected directory. */
  readonly credentialDirectory?: string;
}

export const systemdCredentialFileNameFor = (reference: CredentialReferenceId): string => {
  const parsed = CredentialReferenceIdSchema.parse(reference);
  return parsed.slice(credentialReferencePrefix.length);
};

const credentialPathFor = (
  reference: CredentialReferenceId,
  options: SystemdCredentialReadOptions,
): string => {
  const directory = options.credentialDirectory ?? process.env["CREDENTIALS_DIRECTORY"];
  if (directory === undefined || directory.length === 0 || !isAbsolute(directory)) {
    throw new Error("A systemd-injected absolute CREDENTIALS_DIRECTORY is required");
  }

  const root = resolve(directory);
  const credentialPath = resolve(root, systemdCredentialFileNameFor(reference));
  if (dirname(credentialPath) !== root) {
    throw new Error("Systemd credential reference resolved outside its credential directory");
  }
  return credentialPath;
};

/**
 * Reads process-scoped systemd credential material without exposing it in configuration or logs.
 * The credential reference is constrained to one filename segment before filesystem resolution.
 */
export const readSystemdCredentialText = async (
  reference: CredentialReferenceId,
  options: SystemdCredentialReadOptions = {},
): Promise<string> => readFile(credentialPathFor(reference, options), "utf8");

export const DEFAULT_DOCUMENT_KEY_FILE = "/etc/travelos/credentials/document-key";

/**
 * Reads the document key from a plain file: TRAVELOS_DOCUMENT_KEY_FILE, default
 * /etc/travelos/credentials/document-key. It is not a systemd credential on purpose: a service whose credential
 * file is missing would fail to start, and the documents must only pause. The file must be readable by the
 * service user and by nobody else.
 */
export const readDocumentKeyFile = async (
  environment: Readonly<Record<string, string | undefined>> = process.env,
): Promise<Uint8Array> => {
  const configured = environment["TRAVELOS_DOCUMENT_KEY_FILE"];
  const location =
    configured !== undefined && configured.length > 0 ? configured : DEFAULT_DOCUMENT_KEY_FILE;
  if (!isAbsolute(location)) throw new Error("The document key file path must be absolute");
  return new Uint8Array(await readFile(location));
};

export const DEFAULT_PIXABAY_KEY_FILE = "/etc/travelos/credentials/pixabay-api-key";

/**
 * Reads the Pixabay API key from a plain file: TRAVELOS_PIXABAY_KEY_FILE, default
 * /etc/travelos/credentials/pixabay-api-key (0640 root:travelos). Plain file on purpose, like the document key:
 * without it the services still start and only the Pixabay photo search says it is not configured. The text is
 * returned as is (the caller trims and checks it); it is never logged.
 */
export const readPixabayKeyFile = async (
  environment: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string> => {
  const configured = environment["TRAVELOS_PIXABAY_KEY_FILE"]?.trim();
  const location =
    configured !== undefined && configured.length > 0 ? configured : DEFAULT_PIXABAY_KEY_FILE;
  if (!isAbsolute(location)) throw new Error("The Pixabay key file path must be absolute");
  return readFile(location, "utf8");
};

/** Same resolution as the text reader, for binary material such as a raw 32-byte key. */
export const readSystemdCredentialBytes = async (
  reference: CredentialReferenceId,
  options: SystemdCredentialReadOptions = {},
): Promise<Uint8Array> => new Uint8Array(await readFile(credentialPathFor(reference, options)));
