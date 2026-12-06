import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handleControl } from '../src/core/control.ts'

const fakeAgent = () => {
  const said: string[] = []
  const acted: { name: string, params: unknown, caller: unknown }[] = []
  const agent = {
    owners: ['pe4ka'],
    log: { info: () => {}, warn: () => {} },
    say: (t: string) => { said.push(t) },
    command: async (t: string) => t.startsWith('/'),
    act: async (name: string, params: unknown, opts: { caller: unknown }) => { acted.push({ name, params, caller: opts.caller }); return { ok: true, message: `did ${name}` } },
    status: { snapshot: () => ({ state: 'idle' }) },
    listActions: () => [{ name: 'b' }, { name: 'a' }]
  }
  return { agent: agent as never, said, acted }
}

test('control: act runs as the first owner, say and cmd go out, bad requests are refused', async () => {
  const { agent, said, acted } = fakeAgent()
  assert.deepEqual(await handleControl(agent, { op: 'act', action: 'build_upkeep', params: { job: 'x' } }), { ok: true, message: 'did build_upkeep' })
  assert.deepEqual(acted[0], { name: 'build_upkeep', params: { job: 'x' }, caller: { kind: 'player', name: 'pe4ka' } })
  assert.equal((await handleControl(agent, { op: 'say', text: 'hi' })).ok, true)
  assert.deepEqual(said, ['hi'])
  assert.equal((await handleControl(agent, { op: 'cmd', text: '/time query day' })).ok, true)
  assert.equal((await handleControl(agent, { op: 'cmd', text: 'no slash' })).ok, false)
  assert.deepEqual((await handleControl(agent, { op: 'actions' })).data, ['a', 'b'])
  assert.equal((await handleControl(agent, { op: 'nope' } as never)).ok, false)
})
