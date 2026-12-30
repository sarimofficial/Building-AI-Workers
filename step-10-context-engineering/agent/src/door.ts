// The only way out of a session. The host has no other call to fetch, so a host that isn't on the environment's allow
// list can't be reached by a tool, by the MCP client or by a redirect. This is a check in my own code, not a sandbox
// of the platform's: NOTES.md says what that is worth.

export class HostRefused extends Error {
  readonly host: string;
  constructor(host: string) {
    super(`${host} is not on this environment's allow list, so nothing was sent`);
    this.name = "HostRefused";
    this.host = host;
  }
}

export type Send = (request: Request) => Promise<Response>;
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const THIS_COMPUTER = /^(localhost|127\.0\.0\.1)(:\d+)?$/;

export function openDoor(allowedHosts: readonly string[], send: Send, onRefused: (host: string) => void = () => {}): Fetch {
  return async (input, init) => {
    // A redirect is an answer like any other: following it could lead to a host nobody allowed.
    const request = new Request(input, { ...init, redirect: "manual" });
    const { host, protocol } = new URL(request.url);
    if (!allowedHosts.includes(host) || (protocol !== "https:" && !(protocol === "http:" && THIS_COMPUTER.test(host)))) {
      onRefused(host);
      throw new HostRefused(host);
    }
    return send(request);
  };
}
