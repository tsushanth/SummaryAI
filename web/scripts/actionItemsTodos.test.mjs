// Unit tests for the action-items to-dos button state. Run: npm test
// Node strips the TypeScript types on import (Node >= 22.18).
import test from 'node:test';
import assert from 'node:assert/strict';
import { actionItemsButtonMode, actionItemsMessage, recordingHasTodos } from '../src/lib/actionItemsTodos.ts';

test('a recording stamped by the backend opens the to-dos instead of adding', () => {
  assert.equal(actionItemsButtonMode('2026-12-16T10:00:00Z', false), 'view');
});

test('a press in this session that found or made to-dos switches the button', () => {
  assert.equal(actionItemsButtonMode(null, true), 'view');
});

test('not stamped (older recordings, older backend) keeps the add button', () => {
  assert.equal(actionItemsButtonMode(null, false), 'add');
  assert.equal(actionItemsButtonMode(undefined, false), 'add');
  assert.equal(actionItemsButtonMode('', false), 'add');
});

test('the button answer tells whether the recording has to-dos', () => {
  // v97: nothing created, existing ones in recording_todos
  assert.equal(recordingHasTodos({ todos: [], skipped: 1, recording_todos: [{ id: 'a' }] }), true);
  // created by this press
  assert.equal(recordingHasTodos({ todos: [{ id: 'a' }], recording_todos: [{ id: 'a' }] }), true);
  // older backend without recording_todos, nothing new
  assert.equal(recordingHasTodos({ todos: [], skipped: 2 }), false);
  // no action items at all
  assert.equal(recordingHasTodos({ todos: [], recording_todos: [] }), false);
});

test('messages keep their old meaning', () => {
  assert.equal(actionItemsMessage(0, 2), 'All action items are already in your todos');
  assert.equal(actionItemsMessage(2, 1), 'Added 2 to your todos (1 already there)');
  assert.equal(actionItemsMessage(3, 0), 'Added 3 to your todos');
});
