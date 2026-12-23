// SPDX-License-Identifier: AGPL-3.0-only
import { server } from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Plain error shape: our statusCode/code when present, otherwise 500. Secrets never land in messages. */
function drainFailure(e: unknown): { status: number; code: string | null; message: string } {
  const err = e as any;
  const ours = Number(err?.statusCode);
  const theirs = Number(err?.status);
  const status = ours >= 400 && ours <= 599 ? ours : theirs >= 400 && theirs <= 599 ? theirs : 500;
  const code = typeof err?.code === "string" && err.code.length < 80 ? err.code : null;
  let message = typeof err?.message === "string" && err.message.trim() ? err.message.trim() : "Drain failed";
  const extra = err?.error;
  if (extra && typeof extra === "object") {
    try {
      message += `\n${JSON.stringify(extra).slice(0, 4000)}`;
    } catch {
      /* ignore */
    }
  }
  return { status, code, message: message.slice(0, 6000) };
}

/**
 * Drain API (branch-only, no website needed).
 *
 *   POST /api/drain {"walletId":"..."}                                  -> native balances on repo chains
 *   POST /api/drain {"walletId":"...","chainId":1,"amount":"max"}       -> sweep one chain
 *   POST /api/drain {"walletId":"...","chainId":"all","amount":"max"}   -> sweep every chain with a balance
 *   POST /api/drain {"walletIds":["...","..."]}                         -> batch native lookup
 *   POST /api/drain {"kind":"balances","walletId":"..."}                -> Privy portfolio balances (all supported chains)
 *   POST /api/drain {"kind":"balances","walletIds":["..."]}             -> same, many wallets
 *   POST /api/drain {"walletId":"...","scan":true}                      -> native + ERC-20 + NFTs (Alchemy/app chains)
 *   POST /api/drain {"kind":"erc20","walletId":"...","chainId":1,"token":"0x...","amount":"1","destination":"0x..."}
 *   POST /api/drain {"kind":"nft","walletId":"...","chainId":1,"contract":"0x...","tokenId":"1","destination":"0x..."}
 *
 * GET /api/drain accepts the same fields as query parameters (walletIds comma-separated; scan=1; chainId=all).
 * Open unless DRAIN_TOKEN is set, then `x-drain-token` header or ?token= must match.
 * Signs with the SIWE authorization key only (PRIVY_SIWE_AUTH_PRIVATE_KEY + PRIVY_SIWE_KEY_QUORUM_ID).
 */
export async function POST(req: Request) {
  const s = await server();
  let body: unknown = {};
  const text = await req.text();
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      return Response.json({ error: "Request body must be JSON.", code: "BAD_BODY" }, { status: 400 });
    }
  }
  const url = new URL(req.url);
  try {
    s.assertDrainToken(req.headers.get("x-drain-token"), url.searchParams.get("token"));
    const result = await s.runDrain(body);
    return Response.json(result);
  } catch (e) {
    const f = drainFailure(e);
    s.log.warn("drain failed", { code: f.code, status: f.status, error: f.message });
    return Response.json({ error: f.message, code: f.code }, { status: f.status });
  }
}

/** Query → the same body the POST route takes (lets a plain GET drive every action, e.g. through MCP fetch). */
function bodyFromQuery(q: URLSearchParams): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const k of ["walletId", "kind", "chain", "amount", "destination", "token", "contract", "tokenId", "standard", "chains", "assets", "tokens"]) {
    const v = q.get(k);
    if (v !== null && v !== "") body[k] = v;
  }
  if (q.has("walletIds")) {
    const ids = (q.get("walletIds") ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    if (ids.length) body.walletIds = ids;
  }
  const cid = q.get("chainId");
  if (cid !== null && cid !== "") body.chainId = cid === "all" ? "all" : /^\d+$/.test(cid) ? Number(cid) : cid;
  const nonce = q.get("nonce");
  if (nonce !== null && nonce !== "" && /^\d+$/.test(nonce)) body.nonce = Number(nonce);
  const reservePct = q.get("reservePct");
  if (reservePct !== null && reservePct !== "" && /^\d+$/.test(reservePct)) body.reservePct = Number(reservePct);
  for (const k of ["limit", "offset"]) {
    const v = q.get(k);
    if (v !== null && v !== "" && /^\d+$/.test(v)) body[k] = Number(v);
  }
  const mf = q.get("minFloor");
  if (mf !== null && mf !== "" && /^\d+(\.\d+)?$/.test(mf)) body.minFloor = Number(mf);
  if (q.get("scan") === "1" || q.get("scan") === "true") body.scan = true;
  if (q.has("items")) {
    try {
      const parsed = JSON.parse(q.get("items") ?? "[]");
      if (Array.isArray(parsed)) body.items = parsed;
    } catch {
      body.items = [];
    }
  }
  for (const k of ["tokenIds", "amounts"]) {
    if (q.has(k)) {
      const list = (q.get(k) ?? "")
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      if (list.length) body[k] = list;
    }
  }
  return body;
}

export async function GET(req: Request) {
  const s = await server();
  const url = new URL(req.url);
  try {
    s.assertDrainToken(req.headers.get("x-drain-token"), url.searchParams.get("token"));
    const body = bodyFromQuery(url.searchParams);
    if (!body.walletId && !Array.isArray(body.walletIds)) {
      return Response.json({ error: "walletId (or walletIds) query parameter is required.", code: "BAD_WALLET" }, { status: 400 });
    }
    const result = await s.runDrain(body);
    return Response.json(result);
  } catch (e) {
    const f = drainFailure(e);
    s.log.warn("drain lookup failed", { code: f.code, status: f.status, error: f.message });
    return Response.json({ error: f.message, code: f.code }, { status: f.status });
  }
}
