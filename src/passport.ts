// commons-passport-verify: layered Trust Passport builder and the command-line tool.
// Layers stay separate (never one score): Registered, Works, Reputation (Adapter), Owner links.
import { parseAgentRef, agentKey, layerStatus, PASSPORT_NOTE, PASSPORT_VERSION, REGISTRY, type Status } from "./core.ts";
import { runCheck, newCtx, safeFetch, cleanRemote, validateTarget } from "./checker.ts";
import { readRegistration, adapterIdentity, line, type RpcOptions, type Line } from "./registry.ts";

export interface PassportOptions extends RpcOptions { skipServiceChecks?: boolean }

const LAYER_INFO: Record<string, { title: string; question: string }> = {
  registered: { title: "Registered", question: "Does this agent exist on-chain, and who controls it?" },
  works: { title: "Works", question: "Do its listed services answer correctly right now?" },
  reputation: { title: "Reputation", question: "What do other wallets say about it on Adapter?" },
  owner_links: { title: "Owner links", question: "Do its domain and GitHub point back to it?" },
};
function layer(key: string, lines: Line[], extra: any = {}) {
  return { title: LAYER_INFO[key].title, question: LAYER_INFO[key].question, status: layerStatus(lines.map((l) => ({ status: l.status as Status }))), lines, ...extra };
}
const host = (u: string) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ""; } };

async function worksLayer(services: { name: string; endpoint: string }[], o: PassportOptions) {
  const lines: Line[] = [];
  const proves = "The endpoint answered at check time, and how well (grade A to F from reachability, speed, HTTPS and protocol checks).";
  const dnp = "That the service is safe, honest, or will keep working.";
  if (o.skipServiceChecks) return [line({ id: "works", title: "Listed services", status: "not_applicable", summary: "Service checks were skipped.", proves: "-", does_not_prove: "-" })];
  const seen = new Set<string>();
  for (const s of services.slice(0, 6)) {
    if (!/^https?:\/\//i.test(s.endpoint) || !validateTarget(s.endpoint).url) {
      lines.push(line({ id: "works:" + s.endpoint, title: (s.name || "service") + " · " + String(s.endpoint).slice(0, 80), status: "not_applicable", summary: "Not a public http(s) endpoint, so it was not checked.", proves, does_not_prove: dnp }));
      continue;
    }
    if (seen.has(s.endpoint)) continue;
    seen.add(s.endpoint);
    const r: any = await runCheck({ url: s.endpoint }, { ethRpc: o.ethRpc });
    const res = r?.result;
    if (!res) { lines.push(line({ id: "works:" + s.endpoint, title: (s.name || "service") + " · " + s.endpoint, status: "failed", summary: "Could not be checked.", proves, does_not_prove: dnp })); continue; }
    const good = /^[ABC]$/.test(String(res.grade));
    lines.push(line({ id: "works:" + s.endpoint, title: (s.name || "service") + " · " + s.endpoint, endpoint: s.endpoint, service_type: res.service_type, grade: res.grade, status: good ? "verified" : "failed", summary: res.summary, proves, does_not_prove: dnp }));
  }
  return lines;
}

async function reputationLayer(chain: number, id: string, o: PassportOptions) {
  const proves = "What other wallets recorded about this agent on Adapter: ratings, reviews and stars.";
  const dnp = "That the reviewers are independent people or that the ratings are deserved. Wallets are cheap.";
  if (chain !== 1) return [line({ id: "adapter", title: "Adapter reputation", status: "not_applicable", summary: "Adapter reputation is read for Ethereum agents only.", proves: "-", does_not_prove: "-" })];
  const d = await adapterIdentity(newCtx(), id, o);
  if (d === undefined) return [line({ id: "adapter", title: "Adapter reputation", status: "failed", summary: "Adapterscan could not be read right now.", evidence_url: "https://adapterscan.com/?q=" + id, proves, does_not_prove: dnp })];
  if (d === null) return [line({ id: "adapter", title: "Adapter reputation", status: "not_found", summary: "No Adapter profile for this agent.", evidence_url: "https://adapterscan.com/?q=" + id, proves, does_not_prove: dnp })];
  const rep = d.reputation || {};
  const ratings = Array.isArray(rep.ratings) ? rep.ratings.length : 0;
  const reviews = Array.isArray(rep.reviews) ? rep.reviews.length : 0;
  const stars = typeof rep.stars === "number" ? rep.stars : Array.isArray(rep.starredBy) ? rep.starredBy.length : 0;
  const any = ratings + reviews + stars > 0;
  return [line({ id: "adapter", title: "Adapter reputation", status: any ? "verified" : "not_found", summary: ratings + " rating(s), " + reviews + " review(s), " + stars + " star(s).", evidence_url: "https://adapterscan.com/identity/" + d._ubid, rating_count: ratings, review_count: reviews, adapter_stars: stars, proves, does_not_prove: dnp })];
}

async function domainLayer(chain: number, id: string, reg: any) {
  const proves = "Whoever controls this domain published /.well-known/agent-registration.json naming this registry and agent ID, so the domain and the agent point at each other.";
  const hosts: string[] = [];
  for (const s of reg.services || []) { const h = host(s.endpoint); if (h && /^https:/i.test(s.endpoint) && !hosts.includes(h)) hosts.push(h); }
  if (!hosts.length) return [line({ id: "domain", title: "Domain ownership", status: "not_applicable", summary: "No https endpoints listed.", proves: "-", does_not_prove: "-" })];
  const want = ("eip155:" + chain + ":" + REGISTRY).toLowerCase();
  const ctx = newCtx();
  const out: Line[] = [];
  for (const h of hosts.slice(0, 5)) {
    const u = "https://" + h + "/.well-known/agent-registration.json";
    const dnp = "Who the person or company is." + (/\.(workers\.dev|vercel\.app|netlify\.app|github\.io|pages\.dev|onrender\.com|herokuapp\.com)$/.test(h) ? " This is a free subdomain of a hosting platform, so it proves control of that subdomain only." : "");
    if (!validateTarget(u).url) continue;
    const f = await safeFetch(ctx, u, { headers: { accept: "application/json" }, cap: 65536 });
    let ok = false;
    if (f.ok && f.status === 200 && f.text) {
      try {
        const j = JSON.parse(f.text);
        const regs: any[] = Array.isArray(j?.registrations) ? j.registrations : [j];
        ok = regs.some((r) => String(r?.agentId ?? r?.agent_id ?? "") === String(id) && (String(r?.agentRegistry ?? r?.registry ?? "").toLowerCase().includes(want) || !r?.agentRegistry));
      } catch {}
    }
    out.push(line({ id: "domain:" + h, title: "Domain " + h, status: ok ? "verified" : "not_found", summary: ok ? h + " names this agent in /.well-known/agent-registration.json." : h + " does not publish a matching /.well-known/agent-registration.json.", evidence_url: u, proves, does_not_prove: dnp }));
  }
  return out;
}

export async function buildPassport(agent: string, o: PassportOptions = {}) {
  const ref = parseAgentRef(agent);
  if (ref.kind !== "erc8004") return { error: "invalid_agent", detail: "Pass an ERC-8004 agent ID: 56900 (Ethereum) or base:123 (Base)." };
  const chain = ref.chain, id = ref.id;
  const ctx = newCtx();
  const reg = await readRegistration(chain, id, ctx, o);
  const services = (reg.out.services || []).map((s) => ({ name: s.name || "service", endpoint: s.endpoint }));
  const [w, rep, dom] = await Promise.all([worksLayer(services, o), reputationLayer(chain, id, o), domainLayer(chain, id, reg.out)]);
  const works = w.length ? w : [line({ id: "works", title: "Listed services", status: reg.line.status === "verified" ? "not_found" : "not_applicable", summary: "No services listed yet.", proves: "-", does_not_prove: "-" })];
  const p: any = {
    passport_version: PASSPORT_VERSION,
    agent: { key: agentKey(chain, id), erc8004_id: id, chain: "eip155:" + chain, registry: REGISTRY, name: reg.out.name || null, owner: reg.out.owner || null, agent_wallet: reg.out.agent_wallet || null, controller: reg.out.controller || null },
    checked_at: new Date().toISOString(),
    note: PASSPORT_NOTE,
    scoring: "none: each layer stands alone",
    layers: {
      registered: layer("registered", [reg.line], { details: reg.out }),
      works: layer("works", works),
      reputation: layer("reputation", rep),
      owner_links: layer("owner_links", dom, { human_links_opt_in: true }),
    },
  };
  p.ticks = Object.fromEntries(Object.entries(p.layers).map(([k, v]: any) => [k, v.status]));
  return { passport: p };
}

// ---------- CLI ----------
// commons-passport-verify check-service <url> [--type mcp|x402|api|web]
// commons-passport-verify control <agent> <wallet>
// commons-passport-verify passport <agent> [--skip-service-checks]
async function main(argv: string[]) {
  const [cmd, ...rest] = argv;
  const flag = (n: string) => rest.includes(n);
  const args = rest.filter((a) => !a.startsWith("--"));
  if (cmd === "check-service" && args[0]) {
    console.log(JSON.stringify(await runCheck({ url: args[0], type: rest.includes("--type") ? rest[rest.indexOf("--type") + 1] : undefined }), null, 2));
    return;
  }
  if (cmd === "control" && args[0] && args[1]) {
    const ref = parseAgentRef(args[0]);
    if (ref.kind !== "erc8004") { console.log(JSON.stringify({ error: "invalid_agent" })); return; }
    const { checkControl } = await import("./registry.ts");
    console.log(JSON.stringify(await checkControl(ref.chain, ref.id, args[1]), null, 2));
    return;
  }
  if (cmd === "passport" && args[0]) {
    console.log(JSON.stringify(await buildPassport(args[0], { skipServiceChecks: flag("--skip-service-checks") }), null, 2));
    return;
  }
  console.log("Usage:\n  commons-passport-verify passport <agent> [--skip-service-checks]\n  commons-passport-verify control <agent> <wallet>\n  commons-passport-verify check-service <url> [--type mcp|x402|api|web]\nAgent: 56900 (Ethereum) or base:123 (Base).");
}
if (process.argv[1] && /passport\.ts$|commons-passport-verify$/.test(process.argv[1]) && import.meta.url === new URL("file://" + process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => { console.error(String(e?.message || e)); process.exit(1); });
}
