// DELETE /api/users/account reads no body, so the global body parsers leave it alone: a body that never arrives in full
// must not keep the request waiting in the parser (ScribeAI #369: deletions waited 180 s and ended 400 "request aborted").
import { describe, it, expect } from 'vitest';
import express from 'express';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { skipsBodyParsing, unlessBodiless } from '../src/middleware/bodyParsing.js';

describe('skipsBodyParsing', () => {
  it('matches the account delete with and without the API version prefix', () => {
    expect(skipsBodyParsing({ method: 'DELETE', originalUrl: '/api/users/account', url: '' })).toBe(true);
    expect(skipsBodyParsing({ method: 'DELETE', originalUrl: '/v1/api/users/account?x=1', url: '' })).toBe(true);
  });
  it('leaves every other route to the parsers', () => {
    expect(skipsBodyParsing({ method: 'POST', originalUrl: '/api/users/account', url: '' })).toBe(false);
    expect(skipsBodyParsing({ method: 'DELETE', originalUrl: '/api/users/account/extra', url: '' })).toBe(false);
    expect(skipsBodyParsing({ method: 'DELETE', originalUrl: '/api/push-tokens', url: '' })).toBe(false);
  });
});

/** Sends headers announcing a 100-byte JSON body but only 10 bytes, then waits for an answer. */
function partialBody(port: number, path: string, timeoutMs = 1500): Promise<string | null> {
  return new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1', () => {
      sock.write(`DELETE ${path} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"reason":`);
    });
    let data = '';
    sock.on('data', (d) => { data += d.toString(); if (data.includes('\r\n\r\n')) { sock.destroy(); resolve(data.split('\r\n')[0]!); } });
    setTimeout(() => { sock.destroy(); resolve(null); }, timeoutMs);
  });
}

describe('app wiring', () => {
  const app = express();
  app.use(unlessBodiless(express.json()));
  app.delete('/v1/api/users/account', (req, res) => res.json({ ok: true, body: req.body }));
  app.delete('/api/push-tokens', (req, res) => res.json({ ok: true }));

  it('the account delete answers before its body has arrived', async () => {
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      expect(await partialBody(port, '/v1/api/users/account')).toBe('HTTP/1.1 200 OK');
      // Control: a route that keeps the parser is still waiting for the rest of the body.
      expect(await partialBody(port, '/api/push-tokens', 500)).toBeNull();
    } finally { server.close(); }
  });

  it('the account delete still answers with a full body (ignored)', async () => {
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/v1/api/users/account`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: '{"reason":"x"}' });
      expect(res.status).toBe(200);
      expect((await res.json()).body).toEqual({});
    } finally { server.close(); }
  });
});

describe('index.ts uses the wrapper for both parsers', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  it('wraps express.json and express.urlencoded', () => {
    expect(src).toMatch(/unlessBodiless\(express\.json\(/);
    expect(src).toMatch(/unlessBodiless\(express\.urlencoded\(/);
    expect(src).not.toMatch(/app\.use\(express\.json\(/);
  });
});
