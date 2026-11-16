# config/

Two kinds of files live here:

| File | Owner | May the engine modify it? | Verified at boot? |
|------|-------|---------------------------|-------------------|
| `app.json` | user | no | schema only |
| `risk-limits.json` | user (approved) | **never** | **sha256 against `risk-limits.approved.json`** |
| `risk-limits.approved.json` | approval flow | no | read |
| `strategies.json`, `regimes.json`, `edge.json`, `universe.json`, `costs.json` | developer | no at runtime | added in their milestone |

## Risk-limit hash

`risk-limits.json` is hard risk policy. At every boot HOUSEFLY hashes the file bytes and
compares the result with `risk-limits.approved.json`.

- Match → normal start.
- Missing / mismatched → **SAFE MODE**: dashboard loads, Power is forced OFF, Power ON is
  refused, the UI shows a red banner, and an audit row records the mismatch.

To change a limit, a human edits the file, reviews the diff, and runs:

```sh
npm run approve-risk -- --reason "why this changed"
```

The script prints the old and new values, requires the reason argument, writes the new
hash/metadata, and appends an audit entry. The running app must be restarted afterwards.
The engine, strategies and dashboard cannot change these files or approve a new hash.
