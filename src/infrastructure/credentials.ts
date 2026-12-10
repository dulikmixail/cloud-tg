import { z } from 'zod';

export const credentialsSchema = z
  .strictObject({
    apiId: z.number().int().positive().max(2_147_483_647),
    apiHash: z.string().regex(/^[a-fA-F0-9]{32}$/u),
  })
  .readonly();

export type Credentials = z.infer<typeof credentialsSchema>;
const KEY = 'cloud-tg-api-v1';

export function loadCredentials(): Credentials | undefined {
  try {
    const stored = localStorage.getItem(KEY);
    return stored ? credentialsSchema.parse(JSON.parse(stored)) : undefined;
  } catch {
    return undefined;
  }
}

export function loadConfiguredCredentials(): Credentials | undefined {
  const result = credentialsSchema.safeParse({
    apiId: Number(process.env['NEXT_PUBLIC_TELEGRAM_API_ID']),
    apiHash: process.env['NEXT_PUBLIC_TELEGRAM_API_HASH'],
  });
  return result.data;
}

export function saveCredentials(credentials: Credentials): void {
  localStorage.setItem(KEY, JSON.stringify(credentials));
}

export function clearCredentials(): void {
  localStorage.removeItem(KEY);
}
