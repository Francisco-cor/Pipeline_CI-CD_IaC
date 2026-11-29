'use strict';

const { CircuitBreaker, STATE } = require('../circuitBreaker');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

describe('CircuitBreaker', () => {
  it('opens after the failure threshold and recovers through HALF_OPEN', async () => {
    let fail = true;
    const breaker = new CircuitBreaker(
      async () => {
        if (fail) throw new Error('dependency down');
        return 'ok';
      },
      { failureThreshold: 1, volumeThreshold: 1, timeout: 10, successThreshold: 1 }
    );

    await expect(breaker.fire()).rejects.toThrow('dependency down');
    expect(breaker.getState()).toBe(STATE.OPEN);

    await sleep(20);
    fail = false;
    await expect(breaker.fire()).resolves.toBe('ok');
    expect(breaker.getState()).toBe(STATE.CLOSED);
  });

  it('allows only one trial call while HALF_OPEN', async () => {
    let release;
    const gate = new Promise(resolve => {
      release = resolve;
    });
    let calls = 0;
    const breaker = new CircuitBreaker(
      async () => {
        calls += 1;
        if (calls === 1) throw new Error('first failure');
        await gate;
        return 'recovered';
      },
      { failureThreshold: 1, volumeThreshold: 1, timeout: 5, successThreshold: 1 }
    );

    await expect(breaker.fire()).rejects.toThrow('first failure');
    await sleep(10);

    const probe = breaker.fire();
    await expect(breaker.fire()).rejects.toMatchObject({ code: 'CIRCUIT_OPEN' });
    release();
    await expect(probe).resolves.toBe('recovered');
    expect(breaker.getState()).toBe(STATE.CLOSED);
  });
});
