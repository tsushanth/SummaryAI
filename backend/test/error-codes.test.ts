import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/config/index.js', () => ({ config: { NODE_ENV: 'test' } }));
vi.mock('../src/lib/failureReporter.js', () => ({ reportBackendError: vi.fn() }));

import { Errors, errorHandler } from '../src/middleware/errorHandler.js';

describe('Errors: stable codes', () => {
  it('keeps the generic codes and messages when no specific code is given (old clients unchanged)', () => {
    expect(Errors.notFound('Recording')).toMatchObject({ statusCode: 404, code: 'NOT_FOUND', message: 'Recording not found' });
    expect(Errors.internal('x')).toMatchObject({ statusCode: 500, code: 'INTERNAL_ERROR', message: 'x' });
    expect(Errors.unprocessable('x', { a: 'b' })).toMatchObject({ statusCode: 422, code: 'UNPROCESSABLE_ENTITY', details: { a: 'b' } });
    expect(Errors.badRequest('x')).toMatchObject({ statusCode: 400, code: 'BAD_REQUEST' });
    expect(Errors.conflict('x')).toMatchObject({ statusCode: 409, code: 'CONFLICT' });
  });

  it('carries a specific code and still keeps the English message', () => {
    const e = Errors.unprocessable('Recording transcript is empty', undefined, 'TRANSCRIPT_EMPTY');
    expect(e).toMatchObject({ statusCode: 422, code: 'TRANSCRIPT_EMPTY', message: 'Recording transcript is empty' });
    expect(Errors.notFound('Todo not found', 'TODO_NOT_FOUND').code).toBe('TODO_NOT_FOUND');
  });

  it('serialises code and message in the error envelope', () => {
    const json = vi.fn();
    const res: any = { locals: {}, status: vi.fn(() => ({ json })) };
    errorHandler(Errors.internal('Failed to process question', 'QA_FAILED'), {} as any, res, vi.fn());
    expect(res.status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({ error: { code: 'QA_FAILED', message: 'Failed to process question', details: undefined } });
  });
});

describe('errorHandler: errors raised while reading the request body', () => {
  // 2026-12-18..27: DELETE /api/push-tokens reported as a 500 three times. The app had closed the connection while sending the
  // body (sign-out, app closed); body-parser raised "request aborted" (status 400, type request.aborted) and it was answered as
  // an INTERNAL_ERROR and reported as a server failure.
  const bodyError = (message: string, status: number, type: string) =>
    Object.assign(new Error(message), { status, statusCode: status, expose: true, type });

  it('a body the client stopped sending is not a server error and is not reported', async () => {
    const { reportBackendError } = await import('../src/lib/failureReporter.js');
    (reportBackendError as any).mockClear();
    const json = vi.fn();
    const res: any = { locals: {}, status: vi.fn(() => ({ json })) };
    errorHandler(bodyError('request aborted', 400, 'request.aborted'), { method: 'DELETE', path: '/api/push-tokens' } as any, res, vi.fn());
    expect(res.status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith({ error: { code: 'REQUEST_ABORTED', message: 'The request was not received completely.' } });
    expect(reportBackendError).not.toHaveBeenCalled();
  });

  it('a body over the size limit answers 413, not 500', async () => {
    const { reportBackendError } = await import('../src/lib/failureReporter.js');
    (reportBackendError as any).mockClear();
    const json = vi.fn();
    const res: any = { locals: {}, status: vi.fn(() => ({ json })) };
    errorHandler(bodyError('request entity too large', 413, 'entity.too.large'), { method: 'POST', path: '/api/x' } as any, res, vi.fn());
    expect(res.status).toHaveBeenCalledWith(413);
    expect(json.mock.calls[0][0].error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(reportBackendError).not.toHaveBeenCalled();
  });

  it('an unexpected error is a 500, left for the central reporter (serverErrorReporter) to report once', async () => {
    const { reportBackendError } = await import('../src/lib/failureReporter.js');
    const { ROUTE_ERROR } = await import('../src/middleware/serverErrorReporter.js');
    (reportBackendError as any).mockClear();
    const json = vi.fn();
    const res: any = { locals: {}, status: vi.fn(() => ({ json })) };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const err = new Error('boom');
    errorHandler(err, { method: 'GET', path: '/api/x' } as any, res, vi.fn());
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.locals[ROUTE_ERROR]).toBe(err);
    expect(reportBackendError).not.toHaveBeenCalled();
  });
});
