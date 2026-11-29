'use strict';

const { markOutboxFailed, maxOutboxAttempts, processMessageIdempotently } = require('../queue');

function fakePool(queryResults) {
  const client = {
    query: jest.fn(async () => queryResults.shift() || { rows: [] }),
    release: jest.fn(),
  };
  return { pool: { connect: jest.fn(async () => client) }, client };
}

describe('SQS inbox idempotency', () => {
  it('commits the handler once and skips a redelivery', async () => {
    const first = fakePool([
      { rows: [] },
      { rows: [{ event_id: '11111111-1111-4111-8111-111111111111' }] },
      { rows: [] },
      { rows: [] },
    ]);
    const handler = jest.fn(async () => {});

    const result = await processMessageIdempotently(
      first.pool,
      { event_id: '11111111-1111-4111-8111-111111111111', event: 'orden.creada' },
      'message-1',
      handler
    );

    expect(result.duplicate).toBe(false);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(first.client.query).toHaveBeenCalledWith('COMMIT');

    const second = fakePool([{ rows: [] }, { rows: [] }, { rows: [] }]);
    const duplicate = await processMessageIdempotently(
      second.pool,
      { event_id: '11111111-1111-4111-8111-111111111111', event: 'orden.creada' },
      'message-1',
      handler
    );

    expect(duplicate.duplicate).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(second.client.query).toHaveBeenCalledWith('COMMIT');
  });

  it('rolls back when the domain handler fails', async () => {
    const fake = fakePool([
      { rows: [] },
      { rows: [{ event_id: '22222222-2222-4222-8222-222222222222' }] },
      { rows: [] },
    ]);
    await expect(
      processMessageIdempotently(
        fake.pool,
        { event_id: '22222222-2222-4222-8222-222222222222', event: 'orden.creada' },
        'message-2',
        async () => {
          throw new Error('stock unavailable');
        }
      )
    ).rejects.toThrow('stock unavailable');

    expect(fake.client.query).toHaveBeenCalledWith('ROLLBACK');
  });
});

describe('outbox terminal failures', () => {
  it('marks an event dead once the attempt budget is exhausted', async () => {
    const pool = { query: jest.fn(async () => ({ rows: [] })) };
    const outcome = await markOutboxFailed(
      pool,
      { event_id: '33333333-3333-4333-8333-333333333333', attempts: 10 },
      new Error('SQS rejected the payload')
    );

    expect(outcome.dead).toBe(true);
    expect(outcome.maxAttempts).toBe(10);
    const params = pool.query.mock.calls[0][1];
    expect(params[3]).toBe(true);
    expect(params[2]).toContain('SQS rejected');
  });

  it('keeps retrying before the budget is exhausted', async () => {
    const pool = { query: jest.fn(async () => ({ rows: [] })) };
    const outcome = await markOutboxFailed(
      pool,
      { event_id: '44444444-4444-4444-8444-444444444444', attempts: 2 },
      new Error('temporary')
    );
    expect(outcome.dead).toBe(false);
    expect(pool.query.mock.calls[0][1][3]).toBe(false);
  });

  it('reads OUTBOX_MAX_ATTEMPTS with a safe default', () => {
    expect(maxOutboxAttempts({ OUTBOX_MAX_ATTEMPTS: '3' })).toBe(3);
    expect(maxOutboxAttempts({ OUTBOX_MAX_ATTEMPTS: 'nope' })).toBe(10);
  });
});
