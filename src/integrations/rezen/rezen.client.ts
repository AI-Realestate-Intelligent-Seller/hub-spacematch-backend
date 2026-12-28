// reZEN, Real Brokerage's transaction platform (https://bolt.therealbrokerage.com). reZEN has no "sign in
// with reZEN" for outside apps; its API takes a personal API key in the X-API-KEY header. Each agent creates
// their own key in reZEN and pastes it in the Hub (Settings → App connections), never in a chat.
// For now the Hub only checks who the key belongs to (yenta GET /users/me).
const BASE = "https://yenta.therealbrokerage.com/api/v1";

export class RezenError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export type RezenUser = {
  id?: string;
  firstName?: string;
  lastName?: string;
  fullName?: string;
  displayName?: string;
  emailAddress?: string;
};

/** "Jane Doe · jane@real.com", or "reZEN" when the answer has neither. */
export function rezenLabel(u: RezenUser): string {
  const name = u.displayName || u.fullName || [u.firstName, u.lastName].filter(Boolean).join(" ");
  return [name, u.emailAddress].filter(Boolean).join(" · ").slice(0, 120) || "reZEN";
}

/** GET /users/me: who the key belongs to. Used to check a key before saving it. */
export async function me(apiKey: string): Promise<RezenUser> {
  const res = await fetch(`${BASE}/users/me`, {
    headers: { "X-API-KEY": apiKey, Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new RezenError("reZEN didn't accept that API key. Create a new one in reZEN and paste it again.", res.status);
    }
    throw new RezenError(`reZEN ${res.status}: ${text.slice(0, 200)}`, res.status);
  }
  return (text ? JSON.parse(text) : {}) as RezenUser;
}
