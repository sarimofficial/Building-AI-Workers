// Sets a company's own clock, or lets one more sender send webhooks for it. Only someone who can write to this server's
// D1 database can do it. Local unless you add --remote.
//
//   npm run company:zone -- karachi-foods Asia/Karachi
//   npm run sender:create -- karachi-foods "Indus Packaging"
import { query } from "./d1.mjs";
import { newSenderSql, timeZoneSql } from "./inbox-admin-lib.mjs";

const words = process.argv.slice(2).filter((word) => word !== "--remote");
const remote = process.argv.includes("--remote");
const [what, company, value] = words;

try {
  if (!company || !value || !["zone", "sender"].includes(what)) throw new Error('Use: npm run company:zone -- karachi-foods Asia/Karachi\nor:  npm run sender:create -- karachi-foods "Indus Packaging"');
  const [row] = query(what === "zone" ? timeZoneSql(company, value) : newSenderSql(company, value).sql, { remote });
  if (!row) throw new Error(`There is no company ${company} on this server.`);
  console.log(what === "zone" ? `${row.company}: mornings by the clock of ${row.timeZone}.` : `${row.name} may send webhooks for ${row.company}. Its ID: ${row.id}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
