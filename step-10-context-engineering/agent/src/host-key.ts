// The product's key for this host. Only the portal and the scripts in cli/ have it. Its last day is in the key itself, like
// hk_2027-03-23_<random>: so it ends by itself after 90 days at most, and nobody has to remember to switch it off.
const FORM = /^hk_(\d{4}-\d{2}-\d{2})_[\w-]{32,}$/;
const DAYS = 90;
const DAY_MS = 86_400_000;

// A key without a last day, or with one that is too far away, opens nothing.
export function isInDate(key: string, now: number): boolean {
  const lastDay = Date.parse(FORM.exec(key)?.[1] ?? "");
  return now < lastDay + DAY_MS && lastDay <= now + DAYS * DAY_MS;
}

export function newHostKey(now: number): string {
  const random = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `hk_${new Date(now + DAYS * DAY_MS).toISOString().slice(0, 10)}_${random}`;
}
