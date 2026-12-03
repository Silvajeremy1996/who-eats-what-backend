/**
 * WALMART AFFILIATE API — REQUEST SIGNER  ⚠️ BACKEND ONLY — NEVER SHIP IN THE APP ⚠️
 * ====================================================================================
 * This file lives OUTSIDE the phone app on purpose. It uses the RSA private
 * key, and anything bundled into an app can be extracted by anyone who
 * downloads it. This module belongs on the future backend server (the same
 * backend that will host pairing + push), where the key stays server-side.
 *
 * The phone app never imports this file. It calls the backend's thin proxy
 * endpoints instead — see app/src/services/walmart.ts for the client and
 * app/WALMART-API.md for the full picture.
 *
 * How Walmart Affiliate auth works (verified live 2026-12-03):
 *   stringToSign = consumerId + "\n" + timestampMs + "\n" + keyVersion + "\n"
 *   signature    = base64( RSA-SHA256 sign(stringToSign, privateKey) )
 *   headers      = WM_CONSUMER.ID, WM_CONSUMER.INTIMESTAMP (exact spelling —
 *                  NO underscore between IN and TIMESTAMP; the underscored
 *                  variant gets a 403 "missing required security headers"),
 *                  WM_SEC.KEY_VERSION, WM_SEC.AUTH_SIGNATURE
 *   Signatures are valid for ~180 seconds.
 *
 * Credentials come from the environment on the server — never hard-code them:
 *   WALMART_CONSUMER_ID     Prod Consumer ID from the walmart.io portal
 *   WALMART_KEY_VERSION     "1"
 *   WALMART_PRIVATE_KEY_PEM full PEM contents of the private key
 * (The canonical local copies live in ../walmart-io/ — do not commit them.)
 */

import { createSign } from 'node:crypto';

export interface WalmartCredentials {
  consumerId: string;
  privateKeyPem: string;
  keyVersion: string;
}

export const WALMART_API_BASE =
  'https://developer.api.walmart.com/api-proxy/service/affil/product/v2';

export function credentialsFromEnv(
  env: Record<string, string | undefined> = process.env,
): WalmartCredentials {
  const consumerId = env.WALMART_CONSUMER_ID;
  const rawPem = env.WALMART_PRIVATE_KEY_PEM;
  if (!consumerId || !rawPem) {
    throw new Error(
      'Missing WALMART_CONSUMER_ID / WALMART_PRIVATE_KEY_PEM in the server environment.',
    );
  }
  // Some hosts store the PEM with literal "\n" escapes instead of real
  // newlines — normalize so either form works.
  const privateKeyPem = rawPem.includes('\\n')
    ? rawPem.replace(/\\n/g, '\n')
    : rawPem;
  return { consumerId, privateKeyPem, keyVersion: env.WALMART_KEY_VERSION ?? '1' };
}

/** Build the four signed auth headers for one request. Fresh every call —
 *  the timestamp (and therefore the signature) expires in ~3 minutes. */
export function buildWalmartSignedHeaders(
  creds: WalmartCredentials,
): Record<string, string> {
  const timestamp = Date.now().toString();
  const stringToSign = `${creds.consumerId}\n${timestamp}\n${creds.keyVersion}\n`;
  const signer = createSign('RSA-SHA256');
  signer.update(stringToSign);
  signer.end();
  return {
    'WM_CONSUMER.ID': creds.consumerId,
    'WM_CONSUMER.INTIMESTAMP': timestamp,
    'WM_SEC.KEY_VERSION': creds.keyVersion,
    'WM_SEC.AUTH_SIGNATURE': signer.sign(creds.privateKeyPem, 'base64'),
    Accept: 'application/json',
  };
}

/** Signed GET against the Affiliate API. Returns Walmart's raw JSON. */
export async function walmartApiGet(
  path: string,
  creds: WalmartCredentials,
): Promise<unknown> {
  const res = await fetch(`${WALMART_API_BASE}${path}`, {
    headers: buildWalmartSignedHeaders(creds),
  });
  if (!res.ok) {
    throw new Error(`Walmart Affiliate API ${res.status} on ${path}`);
  }
  return (await res.json()) as unknown;
}

// ---------------------------------------------------------------------------
// The two proxy operations the backend exposes to the app:
//   GET /walmart/search?query=<text>&numItems=<n>
//   GET /walmart/items/<itemId>
// Each returns Walmart's raw JSON; the app maps it (app/src/services/walmart.ts).
// ---------------------------------------------------------------------------

export function proxySearchProducts(
  query: string,
  numItems: number,
  creds: WalmartCredentials,
): Promise<unknown> {
  return walmartApiGet(
    `/search?query=${encodeURIComponent(query)}&numItems=${numItems}`,
    creds,
  );
}

export function proxyLookupProduct(
  itemId: number,
  creds: WalmartCredentials,
): Promise<unknown> {
  return walmartApiGet(`/items/${itemId}`, creds);
}
