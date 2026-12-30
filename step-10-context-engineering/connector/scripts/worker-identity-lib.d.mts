export function newCompanySql(input: { name: string; slug: string }): string[];
export function newWorkerIdentity(input: { organizationId: string; company: string }): { clientId: string; clientSecret: string; sql: string[] };
export function disableWorkerSql(clientId: string): string[];
export const LIST_WORKERS_SQL: string[];
