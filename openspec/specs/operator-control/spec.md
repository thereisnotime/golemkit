# operator-control Specification

## Purpose
Let the operator drive a running bot from a shell on the same machine: run one of its actions, make it say something, send a server command with its permissions, or read its status and action list, without being in game. Each bot listens on a Unix socket in its data directory; `just ctl` talks to it. See docs/guide/control.md.

## Requirements

### Requirement: One socket per bot
Every running agent SHALL listen on `<dataDir>/control.sock` from the time it starts until it stops (for an instance directory, `<instance>/data/control.sock`; otherwise `data/bots/<name>/control.sock`). A stale socket file left by an earlier process SHALL be removed before listening, and the file SHALL be removed when the agent stops.

#### Scenario: bot restarts after a crash
- **WHEN** a bot starts and finds a `control.sock` left behind by a process that died
- **THEN** it removes the old file, listens on a new socket and logs `control socket ready`

#### Scenario: bot stops
- **WHEN** the agent stops
- **THEN** open control connections are closed and `control.sock` is gone

### Requirement: Local only, owner's user only
The control socket SHALL be a Unix domain socket with mode 0600, so only the user account that runs the bot can connect. It SHALL NOT listen on any network port. It SHALL NOT have an authentication scheme of its own: file permissions are the access control.

#### Scenario: another local user
- **WHEN** a different user on the same machine tries to connect to the socket
- **THEN** the connection is refused by the file permissions

#### Scenario: from the network
- **WHEN** someone scans the machine's ports
- **THEN** nothing related to the control socket is listening

### Requirement: Line protocol
A client SHALL send one JSON request per line and SHALL get one JSON answer per line, `{"ok": boolean, "message": string, "data"?: any}`, in the order the requests finish. A line that is not JSON SHALL get `{"ok": false, "message": "not JSON"}` and the connection SHALL stay open. An unknown `op` SHALL get `ok: false` with the list of ops. A connection that buffers more than 64 KiB without a newline SHALL be closed.

#### Scenario: two requests on one connection
- **WHEN** a client writes `{"op":"status"}` and `{"op":"actions"}` on two lines
- **THEN** it reads two answer lines, one with the status snapshot and one with the sorted action names

#### Scenario: garbage line
- **WHEN** a client writes `hello`
- **THEN** it reads `{"ok":false,"message":"not JSON"}` and can still send a valid request

### Requirement: Actions run as the owner
`{"op":"act","action":name,"params":obj}` SHALL run the action through `agent.act` with caller `{kind: "player", name: <first owner>}` at player priority, so owner-only actions work and the action lock and priorities apply as if the owner had asked in game. When the bot has no owners, the caller name SHALL be `operator`. Each act SHALL be logged as `control: act` with the action name. The answer SHALL carry the action's `ok`, `message` and `data`.

#### Scenario: upkeep from a shell
- **WHEN** the operator runs `just ctl ../golemkit-mc-gex act build_upkeep`
- **THEN** the bot runs `build_upkeep` as its first owner and the shell prints the action's result

#### Scenario: act without a name
- **WHEN** a request has `op: "act"` and no string `action`
- **THEN** the answer is `ok: false` with `act needs "action"`

### Requirement: Chat line
`{"op":"say","text":...}` SHALL queue the text through `agent.say` (rate limited, same queue as all chat) and SHALL be logged as `control: say`. Empty text SHALL be refused.

#### Scenario: say
- **WHEN** the operator runs `just ctl Pax say back in 5`
- **THEN** Pax says "back in 5" in chat and the answer is `queued`

### Requirement: Server commands are logged
`{"op":"cmd","text":"/..."}` SHALL send the command through `agent.command`, with the bot's own server permissions, and SHALL log it as `control: command` with the command text before sending. A command that does not start with `/`, is longer than 256 characters, has a line break, or finds the bot disconnected or the chat queue full SHALL be refused with `ok: false`.

#### Scenario: moving mobs out of a build
- **WHEN** the operator runs `just ctl ../golemkit-mc-gex cmd /spreadplayers 114 -176 0 4 false @e[type=minecraft:wolf]`
- **THEN** the log has a `control: command` line with that text, the bot sends it, and the answer is `sent`

#### Scenario: no slash
- **WHEN** a request has `op: "cmd"` and text `time set day`
- **THEN** it is refused and nothing is sent

### Requirement: Status and actions
`{"op":"status"}` SHALL answer with the status snapshot (the same data as `status.json`), and `{"op":"actions"}` with the sorted names of the actions the agent offers.

#### Scenario: actions
- **WHEN** the operator runs `just ctl Pax actions`
- **THEN** the shell prints the sorted list of Pax's action names

### Requirement: CLI
`node src/cli.ts ctl <instance-dir|bot> <op> ...` (and `just ctl`) SHALL find the socket from the instance directory or bot name, send one request and print the answer; it SHALL exit non-zero when the answer is not ok, the socket is missing or the connection fails. Everything after `ctl <name>` SHALL be taken as written, so arguments that look like options (`-176`) need no `--`; a `--` before or after the name SHALL still be accepted and ignored.

#### Scenario: negative coordinate
- **WHEN** the operator runs `just ctl ../golemkit-mc-gex cmd /tp @s 114 70 -176`
- **THEN** the command is sent with `-176` in it and no option error is printed

#### Scenario: bot not running
- **WHEN** there is no `control.sock` for the named bot
- **THEN** the CLI prints `no control socket at <path>` and exits with code 1
