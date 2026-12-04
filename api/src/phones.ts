import { createHash, randomBytes } from 'node:crypto';
import { config } from './config.js';
import { q } from './db.js';

/**
 * Paired phones. Each phone gets its own key, shown once as a QR code on the base station.
 * Only a hash is stored, and the base station can revoke any phone on its own.
 */
export interface Phone { id: number; name: string }

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
let active = new Map<string, Phone>(); // token hash → phone
const lastTouch = new Map<number, number>();

async function reload() {
  const rows = await q<{ id: number; name: string; token_hash: string }>(
    'SELECT id, name, token_hash FROM phones WHERE revoked_at IS NULL');
  active = new Map(rows.map((r) => [r.token_hash, { id: r.id, name: r.name }]));
}

export async function initPhones() {
  // The old shared EXPLORER_TOKEN becomes a phone like any other, so it can be revoked too.
  if (config.explorerToken) {
    await q(`INSERT INTO phones (name, token_hash) VALUES ('Téléphone associé avec la première clé partagée', $1)
             ON CONFLICT (token_hash) DO NOTHING`, [hash(config.explorerToken)]);
  }
  await reload();
}

/** The phone this key belongs to, if it is paired and not revoked. */
export function findPhone(token: unknown): Phone | null {
  if (typeof token !== 'string' || !token) return null;
  const p = active.get(hash(token));
  if (p) {
    const now = Date.now();
    if (now - (lastTouch.get(p.id) ?? 0) > 60_000) {
      lastTouch.set(p.id, now);
      void q('UPDATE phones SET last_seen_at = now() WHERE id = $1', [p.id]);
    }
  }
  return p ?? null;
}

export async function createPhone(name: string) {
  const token = randomBytes(18).toString('base64url');
  const [row] = await q<{ id: number }>('INSERT INTO phones (name, token_hash) VALUES ($1, $2) RETURNING id', [name, hash(token)]);
  await reload();
  return { id: row.id, name, token };
}

export async function revokePhone(id: number) {
  const [row] = await q<Phone>('UPDATE phones SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING id, name', [id]);
  await reload();
  return row ?? null;
}

export const listPhones = () => q(
  'SELECT id, name, created_at, last_seen_at, revoked_at FROM phones ORDER BY revoked_at IS NOT NULL, created_at DESC');
