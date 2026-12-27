// commons-passport-verify: ERC-8004 Identity Registry checks and control checks. Read-only: no keys, no transactions.
import { createPublicClient, http, fallback, parseAbi, getAddress, verifyMessage } from "viem";
import { mainnet, base } from "viem/chains";
import { REGISTRY, ADAPTER, CHAINS } from "./core.ts";
import { safeFetch, newCtx, cleanRemote, validateTarget, type Ctx } from "./checker.ts";

const ABI = parseAbi([
  "function ownerOf(uint256) view returns (address)",
  "function tokenURI(uint256) view returns (string)",
  "function getAgentWallet(uint256) view returns (address)",
  "function isController(uint256,address) view returns (bool)",
]);

export interface RpcOptions { ethRpc?: string; baseRpc?: string; adapterscanUrl?: string }

// Public RPC fallbacks for Base (mainnet.base.org rate-limits at times). Override with baseRpc.
export const BASE_RPC_FALLBACKS = ["https://mainnet.base.org", "https://base-rpc.publicnode.com", "https://base.drpc.org", "https://base.llamarpc.com"];

const isRevert = (e: any): boolean => { let x = e; for (let i = 0; x && i < 8; i++) { if (/execution reverted|ContractFunctionRevertedError|ContractFunctionExecutionError/i.test(String(x.name || "") + " " + String(x.message || "") + " " + String(x.shortMessage || ""))) return true; x = x.cause; } return false; };

export function chainClient(chain: number, o: RpcOptions = {}) {
  if (chain === 8453) {
    const urls = o.baseRpc ? [o.baseRpc, ...BASE_RPC_FALLBACKS.filter((u) => u !== o.baseRpc)] : BASE_RPC_FALLBACKS;
    return createPublicClient({ chain: base, transport: fallback(urls.map((u) => http(u, { timeout: 8000, retryCount: 0 })), { retryCount: 0, shouldThrow: isRevert }) });
  }
  return createPublicClient({ chain: mainnet, transport: http(o.ethRpc || undefined, { timeout: 8000 }) });
}

export interface ControlFacts { chain: number; id: string; wallet: string; found: boolean; readError?: boolean; owner?: string; uriProblem?: "empty" | "unreadable"; agentWallet?: string | null; isController?: boolean | null }
export interface ControlDecision { verified: boolean; method?: "owner" | "agent_wallet" | "adapter_controller"; reason?: string; retry?: boolean }

// Reads who controls an ERC-8004 agent. all=true reads every fact (for reports); otherwise stops at the first match.
export async function readControlFacts(chain: number, id: string, wallet: string, o: RpcOptions = {}, all = false): Promise<ControlFacts> {
  const c = chainClient(chain, o); const w = getAddress(wallet); const tid = BigInt(id);
  const f: ControlFacts = { chain, id, wallet: w, found: false };
  try { f.owner = getAddress(await c.readContract({ address: REGISTRY, abi: ABI, functionName: "ownerOf", args: [tid] }) as string); f.found = true; }
  catch (e) { if (!isRevert(e)) f.readError = true; return f; }
  try {
    const uri = await c.readContract({ address: REGISTRY, abi: ABI, functionName: "tokenURI", args: [tid] }) as string;
    if (!uri || !uri.trim()) f.uriProblem = "empty";
  } catch (e) { if (isRevert(e)) f.uriProblem = "empty"; else f.uriProblem = "unreadable"; }
  if (f.uriProblem) return f;
  if (f.owner === w && !all) return f;
  try {
    const aw = await c.readContract({ address: REGISTRY, abi: ABI, functionName: "getAgentWallet", args: [tid] }) as string;
    f.agentWallet = aw && /[1-9a-f]/i.test(aw.slice(2)) ? getAddress(aw) : null;
  } catch { f.agentWallet = null; }
  if (!all && f.agentWallet === w) return f;
  // Adapter-bound agents: the owner is the Adapter contract, which answers isController(agentId, wallet).
  try { f.isController = (await c.readContract({ address: f.owner as any, abi: ABI, functionName: "isController", args: [tid, w] })) === true; }
  catch { f.isController = null; }
  return f;
}

export function decideControl(f: ControlFacts): ControlDecision {
  if (!f.found && f.readError) return { verified: false, reason: "the registry could not be read right now (network busy). Nothing is wrong with the ID; try again in a minute.", retry: true };
  if (!f.found) return { verified: false, reason: "agent_id not found in the ERC-8004 Identity Registry" };
  if (f.uriProblem === "empty") return { verified: false, reason: "agent record has no profile (empty tokenURI)" };
  if (f.uriProblem === "unreadable") return { verified: false, reason: "could not read agent profile", retry: true };
  if (f.owner === f.wallet) return { verified: true, method: "owner" };
  if (f.agentWallet && f.agentWallet === f.wallet) return { verified: true, method: "agent_wallet" };
  if (f.isController === true) return { verified: true, method: "adapter_controller" };
  return { verified: false, reason: "this wallet does not control that agent_id" };
}

// True when the wallet controls the agent: it owns the identity NFT, is the registered agent wallet,
// or (for Adapter-bound agents) the Adapter says it is the controller. A blank record is refused.
export async function checkControl(chain: number, id: string, wallet: string, o: RpcOptions = {}): Promise<ControlDecision> {
  if (!/^\d{1,12}$/.test(String(id))) return { verified: false, reason: "agent id must be a number" };
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(wallet))) return { verified: false, reason: "wallet must be a 0x address" };
  return decideControl(await readControlFacts(chain, String(id), wallet, o, false));
}

// Direct Adapter check: does the Adapter contract say this wallet controls this (Adapter-bound) agent?
export async function adapterIsController(chain: number, id: string, wallet: string, o: RpcOptions = {}): Promise<boolean | null> {
  try { return (await chainClient(chain, o).readContract({ address: ADAPTER, abi: ABI, functionName: "isController", args: [BigInt(id), getAddress(wallet)] })) === true; }
  catch { return null; }
}

// ---------- registration record (the "Registered" layer) ----------
export interface Registration {
  agent_id: string; chain: string; registry: string; owner?: string; owner_type?: string; agent_wallet?: string;
  registration_file?: { source: string; readable: boolean; read_error?: boolean }; registration_file_url?: string;
  name?: string; description?: string; active?: boolean | null; x402_support?: boolean | null;
  services: { name: string; endpoint: string; version?: string }[];
  controller?: { address: string; confirmed_on_chain: boolean; source: string };
}
export interface Line { id: string; title: string; status: string; summary: string; evidence_url?: string | null; proves: string; does_not_prove: string; checked_at: string; [k: string]: any }

export const nowIso = () => new Date().toISOString();
export function line(o: { id: string; title: string; status: string; summary: string; evidence_url?: string | null; proves: string; does_not_prove: string; [k: string]: any }): Line {
  return { ...o, evidence_url: o.evidence_url || null, checked_at: nowIso() } as Line;
}
const parseJson = (t: any) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };

export async function readRegistration(chain: number, id: string, ctx: Ctx, o: RpcOptions = {}): Promise<{ out: Registration; line: Line }> {
  const c = chainClient(chain, o); const ex = CHAINS[chain].explorer;
  const evidence = ex + "/token/" + REGISTRY + "?a=" + id;
  const proves = "This agent ID exists in the ERC-8004 Identity Registry on " + CHAINS[chain].name + ", and shows which address owns it and what its registration file lists.";
  const dnp = "That the agent is honest, safe or good, or that a real person stands behind it. Anyone can register an agent.";
  const out: Registration = { agent_id: id, chain: "eip155:" + chain, registry: REGISTRY, services: [] };
  let owner: string;
  try { owner = await c.readContract({ address: REGISTRY, abi: ABI, functionName: "ownerOf", args: [BigInt(id)] }) as string; }
  catch (e: any) {
    const msg = String(e && (e.shortMessage || e.message) || "");
    const nf = isRevert(e) || /revert|nonexistent|invalid token/i.test(msg);
    return { out, line: line({ id: "erc8004", title: "ERC-8004 registration", status: nf ? "not_found" : "failed", summary: nf ? "Agent #" + id + " is not in the registry." : "The registry could not be read right now. Try again later.", evidence_url: evidence, proves, does_not_prove: dnp }) };
  }
  out.owner = owner.toLowerCase();
  out.owner_type = out.owner === ADAPTER ? "ERC-8004 Adapter contract (control follows a bound NFT)" : "address";
  let uri = ""; let uriReadFailed = false;
  // A failed tokenURI read (RPC rate limit, timeout) is NOT an empty tokenURI. Only a successful read of "" is empty.
  try { uri = String(await c.readContract({ address: REGISTRY, abi: ABI, functionName: "tokenURI", args: [BigInt(id)] }) || ""); } catch (e: any) { if (isRevert(e)) uri = ""; else uriReadFailed = true; }
  try { const aw = await c.readContract({ address: REGISTRY, abi: ABI, functionName: "getAgentWallet", args: [BigInt(id)] }) as string; if (aw && !/^0x0{40}$/i.test(aw)) out.agent_wallet = aw.toLowerCase(); } catch {}
  let card: any = null; let src = "none";
  if (uri.startsWith("data:application/json;base64,")) { src = "on-chain (data URI)"; try { card = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(uri.slice(29)), (x) => x.charCodeAt(0)))); } catch {} }
  else if (/^data:application\/json(;[^,]*)?,/.test(uri)) { src = "on-chain (data URI)"; try { card = JSON.parse(decodeURIComponent(uri.slice(uri.indexOf(",") + 1))); } catch {} }
  else if (/^(https?|ipfs):\/\//.test(uri)) {
    src = uri.startsWith("ipfs://") ? "IPFS" : "https";
    out.registration_file_url = uri.startsWith("ipfs://") ? "https://ipfs.io/ipfs/" + uri.slice(7).replace(/^ipfs\//, "") : uri;
    if (validateTarget(out.registration_file_url).url) {
      const f = await safeFetch(ctx, out.registration_file_url, { headers: { accept: "application/json" }, cap: 262144 });
      card = f.ok && f.status === 200 ? parseJson(f.text) : null;
    }
  }
  out.registration_file = { source: src, readable: !!card };
  if (card) {
    out.name = cleanRemote(card.name, 80); out.description = cleanRemote(card.description, 300);
    out.active = card.active === undefined ? null : !!card.active; out.x402_support = card.x402Support === undefined ? null : !!card.x402Support;
    const list = Array.isArray(card.services) ? card.services : Array.isArray(card.endpoints) ? card.endpoints : [];
    out.services = list.slice(0, 20).map((s: any) => ({ name: cleanRemote(s?.name, 40), endpoint: cleanRemote(s?.endpoint, 300), version: s?.version ? cleanRemote(s.version, 20) : undefined })).filter((s: any) => s.endpoint);
  }
  // Adapter-bound agents: ask Adapterscan who controls it now, then confirm on-chain with the Adapter's isController.
  if (chain === 1 && out.owner === ADAPTER) {
    const ad = await adapterIdentity(ctx, id, o);
    if (ad && ad.currentControllerHolder && /^0x[0-9a-f]{40}$/i.test(ad.currentControllerHolder)) {
      const confirmed = (await (async () => { try { return await c.readContract({ address: owner as any, abi: ABI, functionName: "isController", args: [BigInt(id), getAddress(ad.currentControllerHolder)] }) === true; } catch { return false; } })());
      out.controller = { address: String(ad.currentControllerHolder).toLowerCase(), confirmed_on_chain: confirmed, source: "Adapterscan + Adapter.isController" };
    }
  }
  if (uriReadFailed && !card) {
    out.registration_file = { source: "unavailable", readable: false, read_error: true };
    return { out, line: line({ id: "erc8004", title: "ERC-8004 registration", status: "failed", summary: "Agent #" + id + " is registered, but its registration file could not be read right now (the network was busy). Try again later.", evidence_url: evidence, proves, does_not_prove: dnp, registration_read_error: true }) };
  }
  const regStatus = card ? (out.services.length ? "verified" : "partial") : "failed";
  const summary = card
    ? (out.services.length ? "" : "Registered. No services listed yet. ") + "Agent #" + id + (out.name ? " (" + out.name + ")" : "") + (out.services.length ? " is registered; owner " : ", owner ") + out.owner!.slice(0, 6) + "…" + out.owner!.slice(-4) + (out.controller ? ", controlled by " + out.controller.address.slice(0, 6) + "…" + out.controller.address.slice(-4) + (out.controller.confirmed_on_chain ? " (confirmed on-chain)" : "") : "") + (out.services.length ? "; " + out.services.length + " service(s) listed." : ".")
    : uri ? "Agent #" + id + " is registered but its registration file could not be read." : "Agent #" + id + " is registered but has no registration file (empty tokenURI).";
  return { out, line: line({ id: "erc8004", title: "ERC-8004 registration", status: regStatus, summary, evidence_url: evidence, proves, does_not_prove: dnp }) };
}

const UBID_RE = /^0x[0-9a-f]{64}$/;
const adapterBase = (o: RpcOptions) => String(o.adapterscanUrl || "https://adapterscan.com").replace(/\/+$/, "");

// Adapterscan lookup for an Ethereum ERC-8004 ID. undefined = lookup failed; null = no Adapter profile.
export async function adapterIdentity(ctx: Ctx, id: string, o: RpcOptions = {}): Promise<any | null | undefined> {
  const s = await safeFetch(ctx, adapterBase(o) + "/api/search?q=" + encodeURIComponent(id) + "&chain=mainnet", { headers: { accept: "application/json" }, cap: 131072 });
  const d = s.ok && s.status === 200 ? parseJson(s.text) : null;
  if (!d || !Array.isArray(d.hits)) return undefined;
  let ubid: string | null = null;
  for (const h of d.hits) { const i = h && h.identity; if (h && h.kind === "identity" && i && String(i.agentId) === id && (i.chain === undefined || i.chain === "mainnet") && UBID_RE.test(String(i.ubid))) { ubid = String(i.ubid); break; } }
  if (!ubid) return null;
  const f = await safeFetch(ctx, adapterBase(o) + "/api/identity/" + ubid, { headers: { accept: "application/json" }, cap: 524288 });
  const p = f.ok && f.status === 200 ? parseJson(f.text) : null;
  return p ? { ...p, _ubid: ubid } : undefined;
}

// Verify an EIP-191 signature (used for the opt-in GitHub link). Read-only.
export async function verifySignature(address: string, message: string, signature: string): Promise<boolean> {
  try { return await verifyMessage({ address: getAddress(address), message, signature: signature as any }); } catch { return false; }
}

export { newCtx };
