// Unit tests for the delete-account helpers. Run: node --test scripts/*.test.mjs
// Node strips the TypeScript types on import (Node >= 22.18).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DELETE_CONFIRM_WORD,
  isDeleteConfirmed,
  deleteAccountGate,
  DELETE_GATE_MESSAGES,
  deleteAccountThenSignOut,
} from '../src/lib/accountDelete.ts';

test('only the exact confirmation word (ignoring surrounding spaces) enables the button', () => {
  assert.equal(DELETE_CONFIRM_WORD, 'DELETE');
  assert.equal(isDeleteConfirmed('DELETE'), true);
  assert.equal(isDeleteConfirmed('  DELETE \n'), true);
  for (const bad of ['', 'delete', 'Delete', 'DELET', 'DELETE ME', 'DELETED', undefined, null]) {
    assert.equal(isDeleteConfirmed(bad), false, String(bad));
  }
});

const gate = (subscription, extra = {}) => deleteAccountGate({ isLoading: false, subscription, ...extra });

test('while the subscription is loading, deletion is not allowed', () => {
  const g = deleteAccountGate({ isLoading: true, subscription: undefined });
  assert.equal(g.canDelete, false);
  assert.equal(g.state, 'checking');
  assert.equal(g.message, 'Checking your subscription…');
});

test('a failed subscription check never counts as "no subscription"', () => {
  const g = deleteAccountGate({ isLoading: false, error: new Error('Request failed with status 500'), subscription: undefined });
  assert.equal(g.canDelete, false);
  assert.equal(g.state, 'check_failed');
  assert.equal(g.message, 'Could not check your subscription. Reload and try again.');
  // Also when an older answer is still cached, even one that said "free", and while a retry is running
  assert.equal(gate({ provider: null, status: 'free' }, { error: new Error('x') }).state, 'check_failed');
  assert.equal(deleteAccountGate({ isLoading: true, error: 'x', subscription: undefined }).state, 'check_failed');
});

test('no answer at all (not loading, no error, no data) is still unknown, not "no subscription"', () => {
  for (const subscription of [undefined, null]) {
    const g = gate(subscription);
    assert.equal(g.canDelete, false);
    assert.equal(g.state, 'checking');
  }
});

test('no subscription: deletion is allowed with no store notice', () => {
  for (const sub of [{ provider: null, status: 'free' }, { status: 'free' }, {}]) {
    assert.deepEqual(gate(sub), { state: 'allowed', canDelete: true, storeNotice: null });
  }
});

test('an active Stripe subscription blocks deletion until it is cancelled', () => {
  const g = gate({ provider: 'stripe', status: 'active' });
  assert.equal(g.canDelete, false);
  assert.equal(g.state, 'stripe_subscription');
  assert.equal(g.message, DELETE_GATE_MESSAGES.stripe);
  assert.match(g.message, /cancel it first/);
});

test('a trialing or past-due Stripe subscription blocks deletion too', () => {
  for (const status of ['trialing', 'past_due']) {
    const g = gate({ provider: 'stripe', status });
    assert.equal(g.canDelete, false, status);
    assert.equal(g.state, 'stripe_subscription', status);
  }
});

test('an ended Stripe subscription does not block deletion', () => {
  for (const status of ['canceled', 'expired', 'free']) {
    assert.deepEqual(gate({ provider: 'stripe', status }), { state: 'allowed', canDelete: true, storeNotice: null }, status);
  }
});

test('a Play or App Store subscription is a warning, not a block', () => {
  for (const status of ['active', 'trialing', 'past_due']) {
    const play = gate({ provider: 'play_store', status });
    assert.equal(play.canDelete, true, status);
    assert.equal(play.storeNotice, DELETE_GATE_MESSAGES.playStore, status);
    assert.match(play.storeNotice, /Google Play/);
    const ios = gate({ provider: 'app_store', status });
    assert.equal(ios.canDelete, true, status);
    assert.equal(ios.storeNotice, DELETE_GATE_MESSAGES.appStore, status);
    assert.match(ios.storeNotice, /App Store/);
  }
  // Ended store subscriptions need no notice
  assert.equal(gate({ provider: 'play_store', status: 'expired' }).storeNotice, null);
  assert.equal(gate({ provider: 'app_store', status: 'canceled' }).storeNotice, null);
});

test('the messages are plain: no exclamation marks', () => {
  for (const m of Object.values(DELETE_GATE_MESSAGES)) assert.equal(m.includes('!'), false, m);
});

test('success: deletes first, then signs out', async () => {
  const calls = [];
  const r = await deleteAccountThenSignOut({
    remove: async () => calls.push('remove'),
    signOut: async () => calls.push('signOut'),
  });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(calls, ['remove', 'signOut']);
});

test('failure: reports the error and does NOT sign the user out', async () => {
  let signedOut = false;
  const r = await deleteAccountThenSignOut({
    remove: async () => {
      throw new Error('Failed to delete account: boom');
    },
    signOut: async () => {
      signedOut = true;
    },
  });
  assert.deepEqual(r, { ok: false, message: 'Failed to delete account: boom' });
  assert.equal(signedOut, false);
});

test('the auth user is already gone after a successful delete, so a sign-out error is ignored', async () => {
  const r = await deleteAccountThenSignOut({
    remove: async () => {},
    signOut: async () => {
      throw new Error('User from sub claim in JWT does not exist');
    },
  });
  assert.deepEqual(r, { ok: true });
});

test('non-Error rejections get a readable message', async () => {
  const r = await deleteAccountThenSignOut({ remove: () => Promise.reject('x'), signOut: async () => {} });
  assert.deepEqual(r, { ok: false, message: 'Failed to delete account' });
});
