// Pure helpers for the Feishu event callback ("将事件发送至开发者服务器").
// Signature: sha256_hex(timestamp + nonce + encryptKey + rawBody).
// Encryption: AES-256-CBC, key = sha256(encryptKey), iv = first 16 bytes of
// the base64-decoded payload.
import { createHash, createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";

// Feishu redelivers a failed push after 15 s, 5 min, 1 h and 6 h (~7.1 h in
// all), and does not document that the timestamp is refreshed. A tight window
// would drop those retries, so the window matches the de-duplication TTL
// instead: replay protection rests on the signature (which covers the
// timestamp) plus event-id de-duplication, and any replay inside the window is
// a duplicate id. Note: the de-dup memory is per process (lost on restart).
const MAX_SKEW_S = 12 * 3600;

export class EventError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "EventError";
    this.status = status;
  }
}

export function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = createHash("sha256").update(a).digest();
  const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y) && a.length === b.length;
}

const aesKey = (encryptKey) => createHash("sha256").update(encryptKey, "utf8").digest();

export function decrypt(encrypted, encryptKey) {
  const buf = Buffer.from(encrypted, "base64");
  if (buf.length < 32 || buf.length % 16 !== 0) throw new EventError(400, "事件密文无效");
  try {
    const d = createDecipheriv("aes-256-cbc", aesKey(encryptKey), buf.subarray(0, 16));
    return Buffer.concat([d.update(buf.subarray(16)), d.final()]).toString("utf8");
  } catch {
    throw new EventError(400, "事件解密失败");
  }
}

/** Inverse of decrypt (used by tests and local tooling). */
export function encrypt(plaintext, encryptKey, iv = randomBytes(16)) {
  const c = createCipheriv("aes-256-cbc", aesKey(encryptKey), iv);
  return Buffer.concat([iv, c.update(plaintext, "utf8"), c.final()]).toString("base64");
}

export function sign({ timestamp, nonce, encryptKey, rawBody }) {
  return createHash("sha256")
    .update(String(timestamp) + String(nonce) + encryptKey, "utf8")
    .update(rawBody)
    .digest("hex");
}

/** @param {{timestamp?:string, nonce?:string, signature?:string, encryptKey:string, rawBody:Buffer, now?:number}} a */
export function verifySignature({ timestamp, nonce, signature, encryptKey, rawBody, now = Date.now() }) {
  if (!timestamp || !nonce || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > MAX_SKEW_S) return false;
  return safeEqual(sign({ timestamp, nonce, encryptKey, rawBody }), signature.toLowerCase());
}

/**
 * Verify and decode one callback request.
 * @returns {{kind:"challenge", challenge:string} | {kind:"event", id:string, type:string, tenantKey:string, body:object}}
 */
export function parseCallback({ rawBody, headers, verificationToken, encryptKey, now = Date.now() }) {
  let outer;
  try {
    outer = JSON.parse(rawBody.toString("utf8"));
  } catch {
    throw new EventError(400, "事件格式无效");
  }
  // With an Encrypt Key configured Feishu always encrypts; plaintext is refused.
  if (!outer || typeof outer.encrypt !== "string") throw new EventError(400, "事件未加密");
  let body;
  try {
    body = JSON.parse(decrypt(outer.encrypt, encryptKey));
  } catch (err) {
    throw err instanceof EventError ? err : new EventError(400, "事件格式无效");
  }
  if (!body || typeof body !== "object") throw new EventError(400, "事件格式无效");

  // The URL-verification request carries no signature headers; the token is
  // the only check, and it is inside the ciphertext.
  if (body.type === "url_verification") {
    if (!safeEqual(body.token, verificationToken)) throw new EventError(401, "校验失败");
    if (typeof body.challenge !== "string") throw new EventError(400, "事件格式无效");
    return { kind: "challenge", challenge: body.challenge };
  }

  const ok = verifySignature({
    timestamp: headers["x-lark-request-timestamp"],
    nonce: headers["x-lark-request-nonce"],
    signature: headers["x-lark-signature"],
    encryptKey,
    rawBody,
    now,
  });
  if (!ok) throw new EventError(401, "签名校验失败");

  const v2 = body.schema === "2.0";
  const token = v2 ? body.header?.token : body.token;
  if (!safeEqual(token, verificationToken)) throw new EventError(401, "校验失败");

  const id = v2 ? body.header?.event_id : body.uuid;
  const type = v2 ? body.header?.event_type : body.event?.type;
  const tenantKey = (v2 ? body.header?.tenant_key : body.event?.tenant_key) ?? "";
  if (typeof id !== "string" || !id || typeof type !== "string") throw new EventError(400, "事件格式无效");
  return { kind: "event", id, type, tenantKey, body };
}

/** Bounded, TTL-based memory of seen event ids (Feishu retries for up to ~7 h). */
export function createDeduper({ max = 100_000, ttlMs = MAX_SKEW_S * 1000, now = Date.now } = {}) {
  const seen = new Map(); // id -> expiresAt, insertion-ordered
  return {
    /** @returns {boolean} true when the id was already seen */
    check(id) {
      const t = now();
      for (const [k, exp] of seen) {
        if (exp > t && seen.size <= max) break;
        seen.delete(k);
      }
      if (seen.has(id)) return true;
      seen.set(id, t + ttlMs);
      return false;
    },
    get size() {
      return seen.size;
    },
  };
}

/**
 * Map a verified event to what the server acts on. Returns null for events the
 * CRM ignores. Only identifiers are kept: no names or field values.
 * @returns {null | {invalidate?: {type:string, [k:string]:unknown}, revokeOpenId?: string}}
 */
export function normalizeEvent({ type, body }) {
  const e = body.event ?? {};
  switch (type) {
    case "approval_instance":
      return {
        invalidate: {
          type: "approval",
          approvalCode: str(e.approval_code),
          instanceCode: str(e.instance_code),
          status: str(e.status),
        },
      };
    case "drive.file.bitable_record_changed_v1":
      return {
        invalidate: {
          type: "bitable",
          appToken: str(e.file_token),
          tableId: str(e.table_id),
          recordIds: (Array.isArray(e.action_list) ? e.action_list : [])
            .map((a) => str(a?.record_id))
            .filter(Boolean),
        },
      };
    case "task.task.updated_v1":
      return { invalidate: { type: "task", taskId: str(e.task_id) } };
    case "task.task.update_user_access_v2":
      return { invalidate: { type: "task", taskId: str(e.task_guid ?? e.task_id) } };
    case "contact.user.deleted_v3":
    case "contact.user.updated_v3": {
      const openId = str(e.object?.open_id);
      return {
        invalidate: { type: type === "contact.user.deleted_v3" ? "user.deleted" : "user.updated", openId },
        revokeOpenId: openId || undefined,
      };
    }
    default:
      return null;
  }
}

const str = (v) => (typeof v === "string" ? v : "");
