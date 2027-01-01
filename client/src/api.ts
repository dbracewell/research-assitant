import type { z } from 'zod';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

export async function responseError(res: Response, fallback: string): Promise<string> {
  const data: unknown = await res.json().catch(() => null);
  if (!isRecord(data)) return fallback;
  if (typeof data.error === 'string' && data.error) return data.error;

  if (isRecord(data.errors) && isRecord(data.errors.fieldErrors)) {
    for (const messages of Object.values(data.errors.fieldErrors)) {
      if (Array.isArray(messages) && typeof messages[0] === 'string') return messages[0];
    }
  }
  return fallback;
}

type RequestOptions<T> = {
  url: string;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  init?: RequestInit;
  fallback: string;
  networkMessage?: string;
};

/** Parse external responses at the boundary instead of trusting their shape. */
export async function requestJson<T>({
  url,
  schema,
  init,
  fallback,
  networkMessage = 'Network error. Check your connection and try again.',
}: RequestOptions<T>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new Error(networkMessage);
  }

  if (!res.ok) throw new Error(await responseError(res, fallback));

  const data: unknown = await res.json().catch(() => null);
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new Error('The server returned an unexpected response. Try again.');
  return parsed.data;
}
