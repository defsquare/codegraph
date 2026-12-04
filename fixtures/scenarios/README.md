# `fixtures/scenarios` — the corpus written for `@codegraph/scenarios`

A small TypeScript corpus (11 files) whose one entry point, `complete_order`,
holds every case the targets of PLAN.md §32.3 must get right. It is not a
program and does not need to type-check: it is read by the extractor, never
built or run.

```bash
pnpm -r build
./bin/codegraph-typescript --src fixtures/scenarios/src --out fixtures/scenarios/expected/model.jsonl
./bin/codegraph scenarios targets fixtures/scenarios/expected/model.jsonl \
  --boundaries fixtures/scenarios/boundaries.json --entry complete_order --exclude 'file:test/**'
```

Run the extractor from the repository root with that relative `--src`: the
typed path is the header's `root`. `boundaries.json` classifies every
operation declared through `defineOperation` as an inbound request (BD-13's
declarations) and files the DOM's `Storage` as a database, so
`localStorage.getItem` is the repository's read.

## The flow of `complete_order`

```
handle (app/routes.ts:11)              raises UNAUTHORIZED, INPUT_INVALID
└─ complete (app/service.ts)           raises INPUT_INVALID under two ifs
   ├─ load (infra/repository.ts)       reads Storage: what it calls is below storage
   │  └─ hydrate (infra/mapper.ts)     raises CORRUPT_ROW
   │     └─ Money.of                   raises AMOUNT_NEGATIVE (below storage here)
   ├─ missing          under `order === undefined`     raises NotFound under nothing
   ├─ Order.complete   under `input.force !== true`    raises ORDER_ALREADY_COMPLETED
   ├─ Money.of  ×2     from the request, lines 32 and 33
   └─ Notifier.send → Mailer.send (dispatch)           raises MAIL_REJECTED
                    → FakeNotifier.send (test/, excluded) raises FAKE_REFUSAL
```

| Rule | What it pins |
|---|---|
| `INPUT_INVALID` in `complete` | a rule under two constructs: the inner is its own condition, the outer goes to `outer`; the code is also raised in the handler, so a code selects two rules |
| `NotFound` in `missing` | a site written under nothing (no `own`, no code) reached by a call written under a condition (`outer`) |
| `ORDER_ALREADY_COMPLETED` | a call step's condition in `outer`, in the calling operation's file |
| `AMOUNT_NEGATIVE` | met first below storage, then from the request: a target with its request path; two request-side calls (`entered` 2) |
| `MAIL_REJECTED` | a path through a dispatch candidate: the target is marked `candidate` |
| `CORRUPT_ROW` | `stored`: refused when a selector names it, counted when none does |
| `cancel_order` | two entries declare this name: `--entry cancel_order` is refused, listing both |

Numbered by file and line, the rules of `complete_order` are 1, 2, 4, 5, 6, 7,
8 (and 9, stored); the walk meets them as 1, 2, 5, 4, 7, 6, 8.
