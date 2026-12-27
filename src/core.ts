// commons-passport-verify: pure helpers (no network, no imports).
// Input parsing, layer status, and the opt-in signed GitHub link format.

export const PASSPORT_VERSION = "0.1.0";
export const PASSPORT_NOTE = "Automated snapshot, not an endorsement, audit or guarantee. Each layer stands alone; there is no combined score.";
export const REGISTRY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432"; // ERC-8004 Identity Registry (same address on Ethereum and Base)
export const ADAPTER = "0xde152afb7db5373f34876e1499fbd893a82dd336"; // ERC-8004 Adapter (Ethereum): owns Adapter-bound agent identities
export const CHAINS: Record<number, { name: string; explorer: string }> = { 1: { name: "Ethereum", explorer: "https://etherscan.io" }, 8453: { name: "Base", explorer: "https://basescan.org" } };

export type Status = "verified" | "partial" | "not_found" | "failed" | "not_applicable";
export type AgentRef = { kind: "erc8004"; chain: number; id: string } | { kind: "wallet"; address: string } | { kind: "invalid"; error: string };

// Accepts "56900", "eth:56900", "eip155:1:56900", "base:123", "8453:123", "eip155:8453:123", or a wallet address.
export function parseAgentRef(v: unknown): AgentRef {
  let s = String(v ?? "").trim();
  try { s = decodeURIComponent(s); } catch {}
  s = s.trim();
  if (!s) return { kind: "invalid", error: "agent is required: an ERC-8004 agent ID (e.g. 56900 or base:123) or a wallet address (0x...)" };
  if (s.length > 120) return { kind: "invalid", error: "agent is too long" };
  if (/^\d{13,}$/.test(s)) return { kind: "invalid", error: "agent_id is too long" };
  if (/^\d{1,12}$/.test(s)) return { kind: "erc8004", chain: 1, id: String(BigInt(s)) };
  let m;
  if ((m = s.match(/^(?:erc8004:|eip155:)?(1|8453):(\d{1,12})$/i))) return { kind: "erc8004", chain: Number(m[1]), id: String(BigInt(m[2])) };
  if ((m = s.match(/^(eth|ethereum|mainnet|base):(\d{1,12})$/i))) return { kind: "erc8004", chain: /base/i.test(m[1]) ? 8453 : 1, id: String(BigInt(m[2])) };
  if (/^0x[0-9a-fA-F]{40}$/.test(s)) return { kind: "wallet", address: s.toLowerCase() };
  return { kind: "invalid", error: "Use an ERC-8004 agent ID (56900 or base:123) or a wallet address." };
}

export function agentKey(chain: number, id: string) { return (chain === 1 ? "" : "base:") + id; }

export function layerStatus(lines: { status: Status }[]): Status {
  const a = lines.filter((l) => l.status !== "not_applicable");
  if (!a.length) return "not_applicable";
  const v = a.filter((l) => l.status === "verified").length, f = a.filter((l) => l.status === "failed").length;
  if (v === a.length) return "verified";
  if (v > 0) return "partial";
  if (f === a.length) return "failed";
  if (a.some((l) => l.status === "partial")) return "partial";
  return f > 0 ? "failed" : "not_found";
}

// ---------- GitHub link (opt-in, EIP-191 signed by the agent's owner/controller wallet) ----------
export const LINK_BEGIN = "-----BEGIN TRUST PASSPORT LINK-----";
export const LINK_END = "-----END TRUST PASSPORT LINK-----";
const GH_USER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
export function validGithubUser(u: string) { return GH_USER.test(u); }

export function linkMessage(o: { chain: number; id: string; github: string; wallet: string; showUsername: boolean; date: string }): string {
  return [
    "The Verified Commons Trust Passport: GitHub link",
    "Agent: ERC-8004 #" + o.id,
    "Registry: eip155:" + o.chain + ":" + REGISTRY,
    "GitHub account: " + o.github,
    "Signer wallet: " + o.wallet.toLowerCase(),
    "Show GitHub username on passport: " + (o.showUsername ? "yes" : "no"),
    "Issued: " + o.date,
    "This links the GitHub account above to this agent. Signing it is not a transaction and costs nothing.",
  ].join("\n");
}

export function parseLinkText(text: string): { message?: string; signature?: string; fields?: Record<string, string>; error?: string } {
  const t = String(text || "").replace(/\r\n?/g, "\n");
  const a = t.indexOf(LINK_BEGIN), b = t.indexOf(LINK_END);
  if (a < 0 || b < 0 || b < a) return { error: "No TRUST PASSPORT LINK block found in the published file." };
  const message = t.slice(a + LINK_BEGIN.length, b).split("\n").map((l) => l.replace(/\s+$/, "")).filter((l, i, arr) => !(l === "" && (i === 0 || i === arr.length - 1))).join("\n").trim();
  const sm = t.slice(b).match(/Signature:\s*(0x[0-9a-fA-F]{130,4000})/);
  if (!sm) return { error: "No Signature: 0x... line after the block." };
  const fields: Record<string, string> = {};
  for (const l of message.split("\n")) { const i = l.indexOf(": "); if (i > 0) fields[l.slice(0, i)] = l.slice(i + 2).trim(); }
  return { message, signature: sm[1], fields };
}

export function checkLinkFields(f: Record<string, string>, o: { chain: number; id: string; githubOwner: string }): { ok: boolean; error?: string; wallet?: string; github?: string; showUsername?: boolean } {
  if (f["Agent"] !== "ERC-8004 #" + o.id) return { ok: false, error: "The message is for a different agent (" + (f["Agent"] || "missing") + ")." };
  if ((f["Registry"] || "").toLowerCase() !== ("eip155:" + o.chain + ":" + REGISTRY).toLowerCase()) return { ok: false, error: "The message names a different registry or chain." };
  const gh = f["GitHub account"] || "";
  if (!validGithubUser(gh) || gh.toLowerCase() !== o.githubOwner.toLowerCase()) return { ok: false, error: "The GitHub account in the message (" + (gh || "missing") + ") is not the account that published the file (" + o.githubOwner + ")." };
  const w = (f["Signer wallet"] || "").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(w)) return { ok: false, error: "Signer wallet is missing or invalid." };
  return { ok: true, wallet: w, github: gh, showUsername: (f["Show GitHub username on passport"] || "no").toLowerCase() === "yes" };
}

export function parseGithubEvidence(u: string): { kind?: "gist" | "file"; owner?: string; gistId?: string; raw?: string; canonical?: string; error?: string } {
  let x: URL; try { x = new URL(String(u || "").trim()); } catch { return { error: "Not a valid URL." }; }
  const p = x.pathname.split("/").filter(Boolean);
  if (x.protocol !== "https:") return { error: "Use an https GitHub URL." };
  const h = x.hostname.toLowerCase();
  if (h === "gist.github.com" && p.length >= 2 && validGithubUser(p[0]) && /^[0-9a-f]{20,40}$/i.test(p[1])) return { kind: "gist", gistId: p[1], canonical: "https://gist.github.com/" + p[0] + "/" + p[1] };
  if (h === "gist.githubusercontent.com" && p.length >= 2 && /^[0-9a-f]{20,40}$/i.test(p[1])) return { kind: "gist", gistId: p[1], canonical: "https://gist.github.com/" + p[0] + "/" + p[1] };
  if (h === "github.com" && p.length >= 5 && p[2] === "blob" && validGithubUser(p[0])) return { kind: "file", owner: p[0], raw: "https://raw.githubusercontent.com/" + [p[0], p[1], ...p.slice(3)].join("/"), canonical: x.origin + x.pathname };
  if (h === "raw.githubusercontent.com" && p.length >= 4 && validGithubUser(p[0])) return { kind: "file", owner: p[0], raw: x.origin + x.pathname, canonical: "https://github.com/" + p[0] + "/" + p[1] + "/blob/" + p.slice(2).join("/") };
  return { error: "Use a public gist (https://gist.github.com/<user>/<id>) or a file in a public repo (https://github.com/<user>/<repo>/blob/<branch>/<file>)." };
}
