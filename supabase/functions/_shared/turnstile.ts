// Cloudflare Turnstile check. Any doubt (timeout, network error, HTTP error, malformed answer) is a failure.
export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const TURNSTILE_TIMEOUT_MS = 5000;

export interface TurnstileOptions {
  readonly secret: string;
  readonly fetch: typeof fetch;
  readonly timeoutMs?: number;
}

export const createTurnstileVerifier =
  ({ secret, fetch: fetchImpl, timeoutMs = TURNSTILE_TIMEOUT_MS }: TurnstileOptions) =>
  async (token: string, remoteIp: string): Promise<boolean> => {
    if (token.length === 0 || token.length > 2048) return false;
    try {
      const form = new URLSearchParams({ secret, response: token });
      if (remoteIp !== "unknown") form.set("remoteip", remoteIp);
      const response = await fetchImpl(TURNSTILE_VERIFY_URL, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) return false;
      const answer = (await response.json()) as { success?: unknown };
      return answer.success === true;
    } catch {
      return false;
    }
  };
