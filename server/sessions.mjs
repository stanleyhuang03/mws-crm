// Server-side sessions. The store interface ({create, get, update, revoke,
// revokeUser, sweep}) is small so a shared store (Redis) can replace the Map.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** HMAC signer with purpose separation, e.g. "session" vs "login". */
export function createSigner(secret) {
  const mac = (purpose, value) =>
    createHmac("sha256", secret).update(purpose + "\0" + value).digest("base64url");
  return {
    sign: (purpose, value) => value + "." + mac(purpose, value),
    unsign(purpose, signed) {
      if (typeof signed !== "string") return null;
      const dot = signed.lastIndexOf(".");
      if (dot <= 0) return null;
      const value = signed.slice(0, dot);
      const got = Buffer.from(signed.slice(dot + 1));
      const want = Buffer.from(mac(purpose, value));
      return got.length === want.length && timingSafeEqual(got, want) ? value : null;
    },
  };
}

export const randomId = (bytes = 32) => randomBytes(bytes).toString("base64url");

export function parseCookies(header) {
  const out = new Map();
  if (typeof header !== "string") return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    // First occurrence wins; later duplicates (e.g. injected) are ignored.
    if (name && !out.has(name)) out.set(name, part.slice(eq + 1).trim());
  }
  return out;
}

/**
 * Cookie helpers bound to the deployment. `__Host-` and `Secure` are dropped
 * only for plain-http localhost development.
 */
export function createCookies({ secret, secure }) {
  const signer = createSigner(secret);
  const prefix = secure ? "__Host-" : "";
  const attrs = (maxAge) =>
    `Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}; Max-Age=${maxAge}`;
  const jar = (name, purpose) => {
    const full = prefix + name;
    return {
      name: full,
      read: (req) => signer.unsign(purpose, parseCookies(req.headers.cookie).get(full)),
      set: (value, maxAgeSeconds) => `${full}=${signer.sign(purpose, value)}; ${attrs(maxAgeSeconds)}`,
      clear: () => `${full}=; ${attrs(0)}`,
    };
  };
  return { session: jar("crm_session", "session"), login: jar("crm_login", "login") };
}

/**
 * @typedef {object} Session
 * @property {string} id
 * @property {import("./types.mjs").Identity} identity
 * @property {import("./types.mjs").Principal} principal
 * @property {number} createdAt
 * @property {number} expiresAt   absolute; never extended
 * @property {number} checkedAt   last time principal was re-resolved
 */

export function createSessionStore({ ttlMs, max = 50_000, now = Date.now }) {
  /** @type {Map<string, Session>} */
  const byId = new Map();
  /** @type {Map<string, Set<string>>} */
  const byUser = new Map();

  function drop(id) {
    const s = byId.get(id);
    if (!s) return false;
    byId.delete(id);
    const set = byUser.get(s.identity.openId);
    set?.delete(id);
    if (set && !set.size) byUser.delete(s.identity.openId);
    return true;
  }

  function sweep() {
    const t = now();
    let n = 0;
    for (const [id, s] of byId) if (s.expiresAt <= t && drop(id)) n++;
    return n;
  }

  return {
    create({ identity, principal }) {
      if (byId.size >= max) {
        sweep();
        // Still full: evict the oldest (Map keeps insertion order).
        while (byId.size >= max) drop(byId.keys().next().value);
      }
      const t = now();
      const session = { id: randomId(32), identity, principal, createdAt: t, expiresAt: t + ttlMs, checkedAt: t };
      byId.set(session.id, session);
      if (!byUser.has(identity.openId)) byUser.set(identity.openId, new Set());
      byUser.get(identity.openId).add(session.id);
      return session;
    },
    get(id) {
      const s = typeof id === "string" ? byId.get(id) : undefined;
      if (!s) return null;
      if (s.expiresAt <= now()) {
        drop(id);
        return null;
      }
      return s;
    },
    update(id, fields) {
      const s = byId.get(id);
      if (s) Object.assign(s, fields);
      return s ?? null;
    },
    revoke: (id) => drop(id),
    revokeUser(openId) {
      const ids = [...(byUser.get(openId) ?? [])];
      for (const id of ids) drop(id);
      return ids.length;
    },
    sweep,
    get size() {
      return byId.size;
    },
  };
}
