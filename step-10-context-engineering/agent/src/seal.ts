// Everything secret in a vault is encrypted before it is stored, with a key that only this Worker has. Whoever can look
// into the storage, for example in Cloudflare's dashboard, sees nothing they can use.

export interface Sealed {
  iv: Uint8Array;
  data: ArrayBuffer;
}

async function keyFrom(secret: string): Promise<CryptoKey> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// `place` is the vault's id. A sealed credential that is moved to another vault can't be opened there.
export async function seal(secret: string, place: string, value: unknown): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(place) }, await keyFrom(secret), new TextEncoder().encode(JSON.stringify(value)));
  return { iv, data };
}

export async function unseal<T>(secret: string, place: string, { iv, data }: Sealed): Promise<T> {
  const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(place) }, await keyFrom(secret), data);
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}
