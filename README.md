# commons-passport-verify

Open, read-only verification for AI agents. It checks whether an agent is registered in the public ERC-8004 Identity Registry, which wallet controls it, and whether the services it lists actually respond. The result is a layered Trust Passport: each layer stands on its own, and there is no single combined score.

Status: local draft (v0.1.0). Not published.

## What it checks

- **Registered**: does the ERC-8004 ID exist on Ethereum or Base, who owns it, and what services does its registration file list?
- **Control**: does a given wallet control the agent? It is verified if the wallet owns the identity, is the registered agent wallet, or (for agents bound through the Adapter) the Adapter contract confirms it with `isController`.
- **Works**: do the listed MCP servers, x402 paid APIs, and plain APIs respond? Each gets a grade from A to F, with plain-English notes.
- **Reputation**: Adapter ratings, reviews, and stars (Ethereum agents).
- **Owner links**: whether a listed domain publishes `/.well-known/agent-registration.json` naming the agent.

Every passport line says what it proves and what it does not prove.

## Safety

- Read-only. No keys, no transactions, no payments.
- Service checks only visit public http(s) endpoints on standard ports, and refuse IP addresses, localhost, and private hostnames.
- Fetched content is treated as data and never executed.

## Use

Requires Node.js 22.6 or newer (runs TypeScript directly).

```
npm install
node --experimental-strip-types src/passport.ts passport 56900
node --experimental-strip-types src/passport.ts passport base:123 --skip-service-checks
node --experimental-strip-types src/passport.ts control 56900 0xYourWallet
node --experimental-strip-types src/passport.ts check-service https://example.com --type api
```

Agent IDs: `56900` means Ethereum; `base:123` means Base.

## Library

```ts
import { buildPassport, checkControl, runCheck } from "./src/index.ts";

const { passport } = await buildPassport("56900");
```

## Files

- `src/core.ts`: agent ID parsing, layer status, GitHub link format
- `src/registry.ts`: ERC-8004 registry reads, control checks, Adapter `isController`
- `src/checker.ts`: service health checks and A–F grading
- `src/passport.ts`: layered passport builder and command-line tool
- `test/`: offline tests

## License

MIT. See [LICENSE](LICENSE).
