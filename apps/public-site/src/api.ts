import type { SiteConfig } from "./config.js";

/** Why a call failed, in terms the pages can speak about. "network" also covers a server that is down. */
export type FailureKind =
  | "network"
  | "not_found"
  | "refused"
  | "captcha"
  | "rate_limited"
  | "too_many"
  | "file_too_large"
  | "token_upload_limit"
  | "unsupported_type"
  | "empty_file"
  | "invalid"
  | "server";

export type ApiResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly kind: FailureKind;
      readonly status: number;
      readonly issues?: readonly { readonly key: string; readonly code: string }[];
    };

export interface FormDefinitionReply {
  readonly slug: string;
  readonly version: number;
  readonly definition: unknown;
}

export interface PageDataReply {
  readonly kind: "QUOTE" | "TRIP_DOCS";
  readonly payload: unknown;
  readonly state: {
    readonly latest: boolean;
    readonly expired: boolean;
    readonly accepted: boolean;
    /** When the link stops working (ISO), or null when the server did not say. */
    readonly expiresAt: string | null;
  };
}

export type PublicActionName = "ACCEPT" | "REQUEST_CHANGES" | "TRAVELLER_DATA";

export interface PublicApi {
  formDefinition(slug: string): Promise<ApiResult<FormDefinitionReply>>;
  submitForm(
    slug: string,
    answers: Record<string, unknown>,
    turnstileToken: string,
  ): Promise<ApiResult<null>>;
  pageData(token: string): Promise<ApiResult<PageDataReply>>;
  action(
    token: string,
    action: PublicActionName,
    payload: unknown,
    turnstileToken: string,
  ): Promise<ApiResult<null>>;
  upload(
    token: string,
    travellerIndex: number,
    file: File,
    turnstileToken: string,
  ): Promise<ApiResult<null>>;
  downloadUrl(token: string, fileId: string): string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const classify = (status: number, body: unknown): FailureKind => {
  const code = isRecord(body) && typeof body["error"] === "string" ? body["error"] : "";
  if (status === 404) return "not_found";
  if (status === 409) return "refused";
  if (status === 429) return code === "rate_limited" ? "rate_limited" : "too_many";
  if (status === 413)
    return code === "token_upload_limit" ? "token_upload_limit" : "file_too_large";
  if (status === 415) return "unsupported_type";
  if (status === 400 && code === "captcha_failed") return "captcha";
  if (status === 400 && code === "empty_file") return "empty_file";
  if (status === 400 || status === 411 || status === 422) return "invalid";
  return status >= 500 ? "server" : "invalid";
};

const readIssues = (body: unknown): { key: string; code: string }[] | undefined => {
  if (!isRecord(body) || !Array.isArray(body["issues"])) return undefined;
  const issues: { key: string; code: string }[] = [];
  for (const item of body["issues"] as unknown[]) {
    if (isRecord(item) && typeof item["key"] === "string" && typeof item["code"] === "string") {
      issues.push({ key: item["key"], code: item["code"] });
    }
  }
  return issues;
};

/** Thin wrappers over the Edge Functions. Never throws: a network failure is a result like any other. */
export const createApi = (
  config: SiteConfig,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): PublicApi => {
  const url = (path: string, query: Record<string, string> = {}): string => {
    const search = new URLSearchParams(query).toString();
    return `${config.functionsOrigin}/${path}${search === "" ? "" : `?${search}`}`;
  };

  const call = async <T>(
    input: string,
    init: RequestInit,
    parse: (body: unknown) => T,
  ): Promise<ApiResult<T>> => {
    let response: Response;
    try {
      response = await fetchImpl(input, { ...init, referrerPolicy: "no-referrer" });
    } catch {
      return { ok: false, kind: "network", status: 0 };
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) {
      const issues = readIssues(body);
      return {
        ok: false,
        kind: classify(response.status, body),
        status: response.status,
        ...(issues === undefined ? {} : { issues }),
      };
    }
    try {
      return { ok: true, value: parse(body) };
    } catch {
      return { ok: false, kind: "server", status: response.status };
    }
  };

  const postJson = (path: string, body: unknown): Promise<ApiResult<null>> =>
    call(
      url(path),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      () => null,
    );

  return {
    formDefinition: (slug) =>
      call(url("form-definition", { slug }), { method: "GET" }, (body) => {
        if (!isRecord(body) || typeof body["slug"] !== "string" || !isRecord(body["definition"])) {
          throw new Error("bad definition");
        }
        return {
          slug: body["slug"],
          version: typeof body["version"] === "number" ? body["version"] : 0,
          definition: body["definition"],
        };
      }),
    submitForm: (slug, answers, turnstileToken) =>
      postJson("submit-form", { slug, answers, turnstileToken }),
    pageData: (token) =>
      call(url("page-data", { token }), { method: "GET" }, (body) => {
        if (!isRecord(body) || !isRecord(body["state"])) throw new Error("bad page");
        const kind = body["kind"];
        const state = body["state"];
        if (kind !== "QUOTE" && kind !== "TRIP_DOCS") throw new Error("bad kind");
        return {
          kind,
          payload: body["payload"] ?? null,
          state: {
            latest: state["latest"] === true,
            expired: state["expired"] === true,
            accepted: state["accepted"] === true,
            expiresAt: typeof state["expiresAt"] === "string" ? state["expiresAt"] : null,
          },
        };
      }),
    action: (token, action, payload, turnstileToken) =>
      postJson("public-action", { token, action, payload, turnstileToken }),
    upload: (token, travellerIndex, file, turnstileToken) =>
      call(
        url("upload", { token, traveller: String(travellerIndex), filename: file.name }),
        {
          method: "POST",
          headers: {
            "content-type": file.type === "" ? "application/octet-stream" : file.type,
            "x-turnstile-token": turnstileToken,
          },
          body: file,
        },
        () => null,
      ),
    downloadUrl: (token, fileId) => url("download", { token, file: fileId }),
  };
};
