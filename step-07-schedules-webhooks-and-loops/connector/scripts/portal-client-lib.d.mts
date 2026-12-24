export const PORTAL_CLIENT_ID: string;
export function portalClientSql(portalUrl: string, clientSecret?: string): { clientSecret: string; sql: string[] };
