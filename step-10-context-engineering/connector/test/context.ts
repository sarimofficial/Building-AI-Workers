import { env } from "cloudflare:workers";
// A tenant context for tests that call createServer directly. In production
// src/index.ts builds it with resolveTenant after verifying the token; here the test
// plays that part. Shared tier unless a test says otherwise.
import type { Role } from "../src/identity";
import { inject } from "vitest";
import type { TenantContext } from "../src/tenancy/context";
import type { TestDatabase } from "./global-setup";

export function contextFor(person: { userId: string; orgId: string; role: Role }, extra: Partial<TenantContext> = {}): TenantContext {
  return { kind: "person", tier: "shared", databaseBinding: null, requestId: crypto.randomUUID(), ...person, ...extra };
}

/** This test file's own databases, which test/global-setup.ts makes for each run. */
export function testDatabase(name: string): TestDatabase {
  const found = inject("testDatabases")[name];
  if (!found) throw new Error(`Add "${name}" to FILES in test/global-setup.ts.`);
  return found;
}

// What src/index.ts passes to createServer: the settings cache (the test KV from
// cloudflare.config.ts, fresh for each test file) and the address for invitation links.
export function testServices() {
  return { cache: env.CACHE, baseUrl: "http://localhost:8787" };
}
