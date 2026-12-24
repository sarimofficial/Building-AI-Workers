// How a supplier signs a webhook, and how the portal checks it. The form is the one of standardwebhooks.com:
//   webhook-id, webhook-timestamp (seconds) and webhook-signature ("v1,<base64>"), over `${id}.${timestamp}.${body}`.
// webhook-sender says who sends. Each sender has a key of its own, made from the portal's one secret and the sender's ID:
// so there is no list of keys to keep, and one supplier's key signs nothing in another's name.

export const VALID_FOR_SECONDS = 5 * 60;
const encoder = new TextEncoder();
const HMAC = { name: "HMAC", hash: "SHA-256" } as const;

const importKey = (raw: BufferSource) => crypto.subtle.importKey("raw", raw, HMAC, false, ["sign", "verify"]);
async function keyOf(secret: string, sender: string): Promise<CryptoKey> {
  return importKey(await crypto.subtle.sign("HMAC", await importKey(encoder.encode(secret)), encoder.encode(`webhook sender ${sender}`)));
}

export interface Signed {
  sender: string;
  id: string;
  // In seconds.
  timestamp: number;
  body: string;
}
const signedText = ({ id, timestamp, body }: Signed) => encoder.encode(`${id}.${timestamp}.${body}`);

export async function sign(secret: string, message: Signed): Promise<Record<string, string>> {
  const signature = await crypto.subtle.sign("HMAC", await keyOf(secret, message.sender), signedText(message));
  return {
    "webhook-sender": message.sender,
    "webhook-id": message.id,
    "webhook-timestamp": String(message.timestamp),
    "webhook-signature": `v1,${btoa(String.fromCharCode(...new Uint8Array(signature)))}`,
  };
}

/** What was really signed, or null: not signed, signed with another key, changed on the way, or more than 5 minutes old. */
export async function verified(secret: string, headers: Headers, body: string, now: number): Promise<Signed | null> {
  const sender = headers.get("webhook-sender") ?? "";
  const id = headers.get("webhook-id") ?? "";
  const time = headers.get("webhook-timestamp") ?? "";
  if (!/^snd_[0-9a-f]{24}$/.test(sender) || !/^[\w.-]{1,100}$/.test(id) || !/^\d{1,12}$/.test(time)) return null;
  const message: Signed = { sender, id, timestamp: Number(time), body };
  if (Math.abs(now / 1000 - message.timestamp) > VALID_FOR_SECONDS) return null;
  const key = await keyOf(secret, sender);
  // More than one is allowed, for a sender that is changing its key.
  for (const one of (headers.get("webhook-signature") ?? "").split(" ").slice(0, 5)) {
    const [version, base64 = ""] = one.split(",");
    if (version !== "v1" || !/^[A-Za-z0-9+/]{43}=$/.test(base64)) continue;
    // verify compares in the same time, whatever was sent.
    if (await crypto.subtle.verify("HMAC", key, Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)), signedText(message))) return message;
  }
  return null;
}
