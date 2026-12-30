export interface Person {
  name: string;
  email: string;
  company: string;
  role: string;
}
export const PEOPLE: (Person & { key: string })[];
export function personSql(person: Person): Promise<{ password: string; sql: string[] }>;
