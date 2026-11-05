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

export function saveCredentials(credentials: Credentials): void {
  localStorage.setItem(KEY, JSON.stringify(credentials));
}

export function clearCredentials(): void {
  localStorage.removeItem(KEY);
}
