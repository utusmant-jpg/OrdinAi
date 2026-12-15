import { createHash } from 'node:crypto';

// The provider restriction is enforced on *every* paid request, independently
// of the short-lived balance check. Never infer coverage from a model ID.
export function passRequest(body: unknown): boolean {
  if (typeof body !== 'string' || !body.includes('"token-pass"')) return false;
  try {
    const only = JSON.parse(body)?.providerOptions?.gateway?.only;
    return Array.isArray(only) && only.length === 1 && only[0] === 'token-pass';
  } catch {
    return false;
  }
}

const checks = new Map<string, { until: number; result: Promise<string> }>();
const unavailable =
  'Could not verify Vercel Token Pass credit. Check the connection and resume.';
export async function checkPassCredit(
  auth: string | null,
  transport: (url: string, init: RequestInit) => Promise<Response>
) {
  if (!auth) return unavailable;
  const id = createHash('sha256').update(auth).digest('hex');
  const now = Date.now();
  const cached = checks.get(id);
  if (cached && cached.until > now) return cached.result;
  for (const [key, entry] of checks) if (entry.until <= now) checks.delete(key);
  const result = (async () => {
    try {
      const response = await transport(
        'https://ai-gateway.vercel.sh/v1/credits',
        {
          headers: { Authorization: auth },
          redirect: 'error',
          cache: 'no-store',
          signal: AbortSignal.timeout(10000),
        }
      );
      if (!response.ok) return unavailable;
      const remaining = (await response.json())?.token_pass?.remaining;
      if (
        !(
          (typeof remaining === 'string' &&
            /^\d+(?:\.\d+)?$/.test(remaining)) ||
          typeof remaining === 'number'
        ) ||
        !Number.isFinite(Number(remaining))
      )
        return unavailable;
      return Number(remaining) > 0
        ? ''
        : 'Vercel Token Pass credit is used up. Resume after the pass resets.';
    } catch {
      return unavailable;
    }
  })();
  checks.set(id, { until: now + 15000, result });
  return result;
}
