/**
 * WHO EATS WHAT — backend server (local build, NOT deployed).
 * ============================================================================
 * Plain Node http, zero dependencies. Run:  node server.ts
 * (Node 24 runs the TypeScript directly.) Listens on PORT (default 8787).
 *
 * Endpoints:
 *   GET    /health
 *   GET    /walmart/search?query=<ingredient>&numItems=<n>
 *   GET    /walmart/items/<itemId>
 *   POST   /pairing                 { deviceId }                 -> pairing record
 *   GET    /pairing/<pairingId>
 *   POST   /pairing/<pairingId>/join { deviceId }                -> pairing record
 *   DELETE /pairing/<pairingId>
 *   POST   /push/register           { deviceId, token, platform }
 *   POST   /push/invite             { pairingId, fromDeviceId, kind, roundId }
 *
 * Walmart credentials come from the environment (WALMART_CONSUMER_ID,
 * WALMART_PRIVATE_KEY_PEM, WALMART_KEY_VERSION) — see walmartSigner.ts.
 * LOCAL DEV ONLY: if the env vars are absent, the server falls back to the
 * canonical local copies in ../walmart-io/ so the stack can be tested on
 * this machine. That fallback must never ship to a deployed server, and no
 * credential value is ever logged.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  credentialsFromEnv,
  proxyLookupProduct,
  proxySearchProducts,
  type WalmartCredentials,
} from './walmartSigner.ts';
import { pairingStore } from './pairing.ts';
import { invitePayload, pushService, type InviteKind } from './push.ts';

// ---------------------------------------------------------------------------
// Credentials: env first; local walmart-io files as a local-dev fallback.
// ---------------------------------------------------------------------------

function loadCredentials(): WalmartCredentials {
  try {
    return credentialsFromEnv();
  } catch {
    const ioDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'walmart-io');
    const idText = readFileSync(join(ioDir, 'consumer-id.txt'), 'utf8');
    const match = idText.match(/Prod Consumer ID \(Key version 1\):\s*([0-9a-fA-F-]{36})/);
    if (!match) throw new Error('No Walmart credentials: env vars unset and consumer-id.txt unparsable.');
    return {
      consumerId: match[1],
      privateKeyPem: readFileSync(join(ioDir, 'WM_IO_private_key.pem'), 'utf8'),
      keyVersion: '1',
    };
  }
}

const creds = loadCredentials();

// ---------------------------------------------------------------------------
// Walmart response simplification — the shape the app consumes.
// ---------------------------------------------------------------------------

interface SimplifiedProduct {
  itemId: number;
  name: string;
  price: number | null;
  listPrice: number | null;
  image: string | null;
  productUrl: string | null;
  addToCartUrl: string | null;
  availableOnline: boolean | null;
}

function simplifyItem(raw: Record<string, unknown>): SimplifiedProduct | null {
  if (typeof raw.itemId !== 'number' || typeof raw.name !== 'string') return null;
  return {
    itemId: raw.itemId,
    name: raw.name,
    price: typeof raw.salePrice === 'number' ? raw.salePrice : null,
    listPrice: typeof raw.msrp === 'number' ? raw.msrp : null,
    image:
      (raw.largeImage as string) ??
      (raw.mediumImage as string) ??
      (raw.thumbnailImage as string) ??
      null,
    // Search results carry the affiliate links under different names:
    // productTrackingUrl (the click link that credits the affiliate) and
    // affiliateAddToCartUrl. The lookup endpoint uses productUrl/addToCartUrl.
    productUrl:
      (raw.productUrl as string) ?? (raw.productTrackingUrl as string) ?? null,
    addToCartUrl:
      (raw.addToCartUrl as string) ?? (raw.affiliateAddToCartUrl as string) ?? null,
    availableOnline: typeof raw.availableOnline === 'boolean' ? raw.availableOnline : null,
  };
}

function itemsOf(data: unknown): Record<string, unknown>[] {
  if (data && typeof data === 'object') {
    const items = (data as { items?: unknown }).items;
    if (Array.isArray(items)) return items as Record<string, unknown>[];
    return [data as Record<string, unknown>];
  }
  return [];
}

// ---------------------------------------------------------------------------
// Tiny http helpers.
// ---------------------------------------------------------------------------

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(text);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function requireString(body: Record<string, unknown>, field: string): string | null {
  const value = body[field];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

// ---------------------------------------------------------------------------
// Routes.
// ---------------------------------------------------------------------------

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname;
  try {
    if (req.method === 'GET' && path === '/health') {
      return sendJson(res, 200, { ok: true, service: 'who-eats-what-backend', time: new Date().toISOString() });
    }

    if (req.method === 'GET' && path === '/walmart/search') {
      const query = url.searchParams.get('query');
      if (!query) return sendJson(res, 400, { error: 'Missing ?query=' });
      const numItems = Math.min(Math.max(Number(url.searchParams.get('numItems') ?? 5) || 5, 1), 25);
      const data = (await proxySearchProducts(query, numItems, creds)) as { totalResults?: number };
      const items = itemsOf(data)
        .map(simplifyItem)
        .filter((p): p is SimplifiedProduct => p !== null);
      return sendJson(res, 200, { query, totalResults: data.totalResults ?? items.length, items });
    }

    const itemMatch = path.match(/^\/walmart\/items\/(\d+)$/);
    if (req.method === 'GET' && itemMatch) {
      let data: unknown;
      try {
        data = await proxyLookupProduct(Number(itemMatch[1]), creds);
      } catch (err) {
        // Walmart answers unknown ids with HTTP 400, code 6001 "Results not
        // found" — notably, fresh/variable-weight items that SEARCH returns
        // are often absent from the lookup catalog. Map that to a clean 404.
        if ((err as Error).message.includes(' 400 ')) {
          return sendJson(res, 404, { error: 'Product not found in the Walmart lookup catalog' });
        }
        throw err;
      }
      const product = itemsOf(data).map(simplifyItem).find((p) => p !== null) ?? null;
      if (!product) return sendJson(res, 404, { error: 'Product not found' });
      return sendJson(res, 200, product);
    }

    if (req.method === 'POST' && path === '/pairing') {
      const body = await readJsonBody(req);
      const deviceId = requireString(body, 'deviceId');
      if (!deviceId) return sendJson(res, 400, { error: 'Missing deviceId' });
      return sendJson(res, 201, pairingStore.createPairing(deviceId));
    }

    const pairingMatch = path.match(/^\/pairing\/([0-9a-fA-F-]+)$/);
    if (req.method === 'GET' && pairingMatch) {
      const record = pairingStore.getPairing(pairingMatch[1]);
      if (!record) return sendJson(res, 404, { error: 'Pairing not found' });
      return sendJson(res, 200, record);
    }
    if (req.method === 'DELETE' && pairingMatch) {
      if (!pairingStore.removePairing(pairingMatch[1])) {
        return sendJson(res, 404, { error: 'Pairing not found' });
      }
      return sendJson(res, 200, { removed: true });
    }

    const joinMatch = path.match(/^\/pairing\/([0-9a-fA-F-]+)\/join$/);
    if (req.method === 'POST' && joinMatch) {
      const body = await readJsonBody(req);
      const deviceId = requireString(body, 'deviceId');
      if (!deviceId) return sendJson(res, 400, { error: 'Missing deviceId' });
      const record = pairingStore.joinPairing(joinMatch[1], deviceId);
      if (!record) return sendJson(res, 404, { error: 'Pairing not found or already joined' });
      return sendJson(res, 200, record);
    }

    if (req.method === 'POST' && path === '/push/register') {
      const body = await readJsonBody(req);
      const deviceId = requireString(body, 'deviceId');
      const token = requireString(body, 'token');
      if (!deviceId || !token) return sendJson(res, 400, { error: 'Missing deviceId or token' });
      const platform = body.platform === 'android' || body.platform === 'ios' ? body.platform : 'unknown';
      const record = pushService.registerToken(deviceId, token, platform);
      // Never echo the token back.
      return sendJson(res, 201, { deviceId: record.deviceId, platform: record.platform, registeredAt: record.registeredAt });
    }

    if (req.method === 'POST' && path === '/push/invite') {
      const body = await readJsonBody(req);
      const pairingId = requireString(body, 'pairingId');
      const fromDeviceId = requireString(body, 'fromDeviceId');
      const roundId = requireString(body, 'roundId');
      const kind = body.kind === 'snack' ? 'snack' : body.kind === 'dinner' ? 'dinner' : null;
      if (!pairingId || !fromDeviceId || !roundId || !kind) {
        return sendJson(res, 400, { error: 'Missing pairingId, fromDeviceId, roundId, or kind (dinner|snack)' });
      }
      const partner = pairingStore.partnerOf(pairingId, fromDeviceId);
      if (!partner) return sendJson(res, 404, { error: 'No partner paired for this device' });
      const result = await pushService.sendPush(partner, invitePayload(kind as InviteKind, roundId));
      return sendJson(res, 200, { toDeviceId: partner, ...result });
    }

    return sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    // Walmart errors surface as a status only — no credential material.
    console.error(`[server] ${req.method} ${path} failed: ${(err as Error).message}`);
    return sendJson(res, 502, { error: 'Upstream request failed' });
  }
});

const port = Number(process.env.PORT ?? 8787);
server.listen(port, () => {
  console.log(`who-eats-what backend listening on http://localhost:${port}`);
});
