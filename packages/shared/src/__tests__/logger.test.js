'use strict';

const { createLogger, redact } = require('../logger');

describe('structured logger', () => {
  it('redacts sensitive keys recursively', () => {
    expect(
      redact({
        authorization: 'Bearer abc',
        password: 'p',
        nested: { apiKey: 'k', token: 't', safe: 'visible' },
        list: [{ cookie: 'c' }],
      })
    ).toEqual({
      authorization: '[REDACTED]',
      password: '[REDACTED]',
      nested: { apiKey: '[REDACTED]', token: '[REDACTED]', safe: 'visible' },
      list: [{ cookie: '[REDACTED]' }],
    });
  });

  it('serialises one JSON line and keeps the correlation requestId', () => {
    const write = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const logger = createLogger('test-service');
    logger.info('http_request', {
      requestId: 'req-1',
      authorization: 'Bearer secret',
      nested: { token: 'abc' },
      status: 200,
    });
    const line = JSON.parse(write.mock.calls[0][0]);
    write.mockRestore();
    expect(line).toMatchObject({
      level: 'info',
      service: 'test-service',
      message: 'http_request',
      requestId: 'req-1',
      authorization: '[REDACTED]',
      nested: { token: '[REDACTED]' },
      status: 200,
    });
  });
});
