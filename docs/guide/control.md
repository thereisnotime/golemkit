---
scope: core
---

# Operator control socket

Every running bot listens on a Unix socket, `control.sock` in its data directory, so you can
drive it from a shell on the same machine without logging in to the game: run one of its
actions, make it say something, send a server command with its permissions, or ask what it is
doing.

```
just ctl <instance-dir|bot> act <action> [json params]
just ctl <instance-dir|bot> say <text>
just ctl <instance-dir|bot> cmd </command>
just ctl <instance-dir|bot> status
just ctl <instance-dir|bot> actions
```

`just ctl` is `node src/cli.ts ctl`. The first argument is an instance directory (the socket is
`<instance>/data/control.sock`) or a bot name (`data/bots/<name>/control.sock`). It prints the
answer and exits 1 when the bot refused or isn't running.

## Examples

```
just ctl ../golemkit-mc-gex act build_upkeep
just ctl ../golemkit-mc-gex act goto '{"x":114,"z":-176}'
just ctl Pax say back in five minutes
just ctl Pax status
just ctl ../golemkit-mc-gex cmd /spreadplayers 114 -176 0 4 false @e[type=minecraft:wolf,distance=..40]
```

The last one moved 28 wolves out of the ice palace footprint, where they stood in cells the
server refused to fill. Everything after `ctl <name>` is passed on as written, so negative
numbers such as `-176` need no `--` (a `--` still works). The shell still sees the line, so quote
anything it would expand: `'{...}'` for JSON, and selectors with `*` or spaces.

## Operations

| op | what it does | logged as |
|----|--------------|-----------|
| `act` | runs the action through `agent.act` as the bot's first owner (`operator` when it has none), at player priority. Owner-only actions work, and the [action lock](/concepts/architecture#the-action-lock-and-priorities) treats it like an order from the owner in game | `control: act` |
| `say` | one chat line through `agent.say`, same rate-limited queue as everything else | `control: say` |
| `cmd` | a server command through `agent.command`, with the bot's own permissions. Refused unless it starts with `/`, is one line, at most 256 characters, and the bot is connected | `control: command` |
| `status` | the status snapshot, the same data as `just status` (see [Status](./status)) | |
| `actions` | the sorted names of the actions the bot offers | |

## Security

- Local only. It is a Unix domain socket; nothing listens on the network.
- Mode 0600. Only the user account that runs the bot can open it. There is no password or token:
  anyone who can run commands as that user can already read the bot's files and `.env`.
- Actions run as the owner, so a control request can do whatever the owner can order in game,
  and no more than that. Server commands run with the bot's permissions on the server: if the bot
  is an operator, so is anyone with the socket.
- Every `act`, `say` and `cmd` is written to the bot's log, commands with their text (cut at 120
  characters).

## Protocol

For scripts that want to talk to the socket directly: one JSON request per line, one JSON answer
per line.

```
{"op":"act","action":"build_upkeep","params":{}}
{"op":"say","text":"hello"}
{"op":"cmd","text":"/time query day"}
{"op":"status"}
{"op":"actions"}
```

Each answer is `{"ok": true|false, "message": "...", "data": ...}` (`data` only when there is
some). Several requests can go over one connection; answers come back as each one finishes. A
line that isn't JSON gets `{"ok":false,"message":"not JSON"}`.

```
printf '%s\n' '{"op":"actions"}' | socat - UNIX-CONNECT:../golemkit-mc-gex/data/control.sock
```

The socket is created when the agent starts and removed when it stops; a stale file from a
crashed process is replaced on the next start. The code is `src/core/control.ts` (game-agnostic:
it only uses `agent.act`, `agent.say` and `agent.command`) and `controlCli` in `src/cli.ts`.
