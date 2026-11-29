// `node --import <golemkit>/src/core/reload/register.ts ...`: installs the resolve hook so code
// outside the repo (an instance's tests, docs/guide/instances.md) can import `golemkit`,
// `golemkit/skills`, ... without a node_modules link.
import { resolve } from 'node:path'
import { installReloadHooks } from './hooks.ts'

installReloadHooks(resolve(import.meta.dirname, '..', '..', '..'))
