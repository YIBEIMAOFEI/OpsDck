# OpsDck

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.13-339933.svg)](https://nodejs.org)

An SSH-centric local operations workbench. One host tab, one SSH connection. Terminal splits, system metrics, Docker actions and SFTP browsing each use their own SSH channel. **No agent on the remote host.**

![OpsDck demo workspace](docs/workspace.png)

> 中文文档见 [README.md](README.md)。

## What it is

A single-user workstation tool for a handful of Linux boxes. The point is one screen: you SSH in, and the same page shows CPU/memory/network/disk, which process belongs to which container, Docker state and logs, cluster workloads, and a read-only SFTP browser — without opening four different tools.

It is deliberately **not** a bastion host. No multi-user auth, no audit trail, no session recording, no persistence. Read the boundaries before deploying it anywhere shared.

## Run

On Windows, double-click [OpsDck.cmd](OpsDck.cmd). It installs dependencies and builds on first run, then opens <http://127.0.0.1:4317/>. Port conflicts: `OpsDck.cmd -Port 4318`.

Or with Node.js 22.13+ and pnpm 11:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

The server reads only the local `dist/` directory and listens on `127.0.0.1:4317`.

## Portable executable

`pnpm package` produces a single `dist-portable/OpsDck.exe` plus a release zip. It bundles the official Node.js runtime, so the target machine needs no Node.js, no pnpm and no administrator rights. Nothing is extracted at run time.

First build downloads the runtime into `.cache/node/`. Use `OPSDCK_NODE_EXE` to point at an existing `node.exe`, or `OPSDCK_NODE_VERSION` to change the version.

```powershell
$env:OPSDCK_EXE='dist-portable\OpsDck.exe'; pnpm test:browser
```

The exe is not code-signed, so SmartScreen may warn on first launch from another machine.

## Security model

The service is loopback-only and has no login. It therefore treats **every browser tab as hostile**: `Host` and `Origin` validation against DNS rebinding, a per-process token delivered through `fetch` + the WebSocket subprotocol, real-path containment for static files, and a strict CSP.

The full threat model — including what it explicitly does **not** defend against — is in [docs/local-gateway-threat-model.md](docs/local-gateway-threat-model.md) (Chinese). Report vulnerabilities privately, see [SECURITY.md](SECURITY.md).

## Limits

Single trusted user on a trusted machine. HTTP in the clear on loopback. No team auth, no multi-tenancy, no scheduled collection, no alerting, no jump host, no background session recovery. Do not forward the port anywhere.

## Verification

```sh
pnpm test           # unit + SSH session integration tests (real ssh2 server fixture)
pnpm test:browser   # Playwright end-to-end against a loopback SSH server
```

## License

[MIT](LICENSE)
