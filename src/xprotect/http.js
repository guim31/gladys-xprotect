// -----------------------------------------------------------------------------
// The HTTP seam of the XProtect client: one request over node:http or
// node:https, answered as a whole body. The tests replace it with the fake API
// Gateway (test/helpers/fakeXProtect.js), which speaks the same shape.
//
// node:http rather than fetch: an API Gateway on the LAN often presents a
// self-signed certificate (or one issued for another name), which fetch
// cannot be told to accept without a dependency. Accepting it is an option of
// the configuration, off by default.
// -----------------------------------------------------------------------------

import http from 'node:http';
import https from 'node:https';

// A camera or alarm list of a large system is a few hundred kilobytes;
// anything far larger is not an answer of the API Gateway.
export const MAX_BODY_BYTES = 8 * 1024 * 1024;

// Node's codes for a certificate it does not trust.
export const CERTIFICATE_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

export class HttpError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'HttpError';
    this.code = code;
  }
}

/**
 * @param {string} url
 * @param {object} [options]
 * @param {string} [options.method]
 * @param {Record<string, string>} [options.headers]
 * @param {string} [options.body]
 * @param {number} [options.timeoutMs] idle timeout of the socket
 * @param {boolean} [options.insecure] accept a certificate Node does not trust
 * @returns {Promise<{ status: number, headers: object, body: Buffer }>}
 */
export function request(
  url,
  { method = 'GET', headers = {}, body, timeoutMs = 10_000, insecure = false } = {},
) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const secure = target.protocol === 'https:';
    const req = (secure ? https : http).request(target, {
      method,
      headers: {
        Connection: 'close',
        ...(body !== undefined ? { 'Content-Length': Buffer.byteLength(body) } : {}),
        ...headers,
      },
      ...(secure ? { rejectUnauthorized: !insecure } : {}),
    });
    let settled = false;
    const fail = (err) => {
      if (!settled) {
        settled = true;
        reject(err instanceof HttpError ? err : new HttpError(err.message, err.code));
      }
    };
    req.setTimeout(timeoutMs, () => {
      req.destroy(new HttpError(`No answer within ${Math.round(timeoutMs / 1000)} s`, 'ETIMEDOUT'));
    });
    req.on('error', fail);
    req.on('response', (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          req.destroy(new HttpError('Answer too large', 'EFBIG'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('error', fail);
      res.on('end', () => {
        if (!settled) {
          settled = true;
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
        }
      });
    });
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}
