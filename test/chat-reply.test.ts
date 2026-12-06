import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chatReply, REPLY_MAX_CHARS } from '../src/llm/runtime.ts'

test('chatReply: short text passes through with whitespace folded', () => {
  assert.equal(chatReply('hello\n  there'), 'hello there')
})

test('chatReply: a 600-char answer is no longer cut (it was cut at 400 mid-word)', () => {
  const t = 'Right-click a block to apply it there, and hold Ctrl while scrolling to change the size. '.repeat(7).trim()
  assert.ok(t.length > 400 && t.length < REPLY_MAX_CHARS)
  assert.equal(chatReply(t), t)
})

test('chatReply: too long is cut at a sentence end, never mid-word', () => {
  const t = 'One sentence here. '.repeat(100)
  const r = chatReply(t, 200)
  assert.ok(r.length <= 200)
  assert.ok(r.endsWith('here. …') || r.endsWith('here. …'.replace('. ', '.')), r)
  assert.ok(!/\w…$/.test(r))
})

test('chatReply: no sentence end falls back to the last space', () => {
  const r = chatReply('word '.repeat(100), 50)
  assert.match(r, /word …$/)
})
