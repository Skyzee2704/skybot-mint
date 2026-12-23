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
 *   POST /api/drain {"walletId":"..."}                                  -> native balances on all chains
 *   POST /api/drain {"walletId":"...","chainId":1,"amount":"max"}       -> sweep one chain (default destination: drain wallet)
 *   POST /api/drain {"walletId":"...","chainId":"all","amount":"max"}   -> sweep every chain with a balance
 *   GET  /api/drain?walletId=...                                        -> native balances on all chains
 *
 * Optional fields: destination, amount ("max" or decimal), nonce, reservePct.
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

export async function GET(req: Request) {
  const s = await server();
  const url = new URL(req.url);
  const walletId = url.searchParams.get("walletId") ?? url.searchParams.get("wallet");
  try {
    s.assertDrainToken(req.headers.get("x-drain-token"), url.searchParams.get("token"));
    if (!walletId) {
      return Response.json({ error: "walletId query parameter is required.", code: "BAD_WALLET" }, { status: 400 });
    }
    const result = await s.runDrain({ walletId });
    return Response.json(result);
  } catch (e) {
    const f = drainFailure(e);
    s.log.warn("drain lookup failed", { code: f.code, status: f.status, error: f.message });
    return Response.json({ error: f.message, code: f.code }, { status: f.status });
  }
}
