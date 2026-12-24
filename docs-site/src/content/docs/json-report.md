---
title: JSON report
description: The shape of what wacz-validator-validate prints, and what is promised about it.
---

`wacz-validator-validate` prints one JSON object to stdout. **That is its only output
format** — there is no flag to switch (to read the same report interactively,
use the separate `wacz-validator` binary from `@wacz-validator/tui`). It is the interface for
CI scripts and for anything downstream of wacz-validator, so its shape is deliberate
rather than incidental.

```sh
wacz-validator-validate samples/wikipedia.wacz | jq '.summary'
```

## Top level

```ts file="packages/core/src/validate/domain.ts#report"
```

**"Is this archive usable?" is `summary.failed === 0`.** That answer used to be
cached in a separate field; it only created room to disagree with `summary`, so
it is gone.

```sh
wacz-validator-validate a.wacz | jq '.summary.failed == 0'
```

`issues` are in rule registration order, which means the structural checks come
first and the most likely producer bug tends to be near the top.

### `source` — which archive this was

It takes one of three shapes.

| `kind` | field | example |
| --- | --- | --- |
| `file` | `path` | `/var/archives/a.wacz` (an **absolute** path) |
| `s3` | `uri` | `s3://bucket/key.wacz` |
| `http` | `url` | `https://example.com/a.wacz` |

**The `http` form has its query stripped.** When a signed URL
(`?X-Amz-Signature=…`) was validated, leaving that signature in the report would
let anyone who can read the report read the archive until it expires. A
signature is a credential, not an answer to "which archive is this" — the same
reason `s3` carries no connection settings (`forcePathStyle`) in its `uri`.

## Summary

```ts file="packages/core/src/validate/domain.ts#report-summary"
```

`durationMs` measures the validation run, not process startup.

**The counts are not in one unit.** `passed` counts rules (those that raised no
`error`; a rule that raised only warnings is counted here), while `failed`,
`warnings` and `info` count issues: one rule that reports three errors makes
`failed` 3. To count by rule, read [`rules`](#rules--one-row-per-rule).

## Issues

Each issue names the rule that raised it, so a report can be filtered or diffed
by rule without parsing prose:

- `rule` — the stable `<area>/<short-name>` identifier, the same string used in
  the [Rules](/wacz-validator/rules/) table. Never localised, never reformatted between
  versions.
- `severity` — after profile re-grading, so this is what the run actually
  decided rather than the rule's default.
- `messageKey` + `params` — the message is **not** pre-rendered prose. core
  keeps an i18n key and the runtime values; the renderer resolves them against a
  locale catalogue. That is what lets the TUI and capture-workbench (a browser
  client) present the same report in different languages.
- `location` — where in the archive, when the rule can say.
- `details` — rule-specific extras: a hash diff, a hex dump. Deliberately
  untyped; a renderer formats it per rule.
- `docs` — links to the clause in the source specification, so a reader can go
  from a finding to the text that motivates it.
- `conformance` — how strongly the **specification** demands it: `MUST`,
  `MUST NOT`, `SHOULD`, `SHOULD NOT`, `MAY`. Resolved from the rule name rather
  than written by the rule, so the rule definition stays the single source.

### One finding repeated across a file is folded

The `warc/*` rules that check WARC 1.1 records can find the same thing in every
record of a file, and so can `browserhive/redacted-records`,
`browserhive/http-message-length` and `browserhive/digest-form`.
`browserhive/trace-shape` can find the same thing on every line of
`trace/events.jsonl`, and `browserhive/random-shape` on every line of
`random/values.jsonl`. These rules report the first four occurrences of a message
in a file, and the fourth carries the number of the rest in `params.more`; its
`message` ends with "(and N more like this in the same file)". `summary` counts
the issues in the report, not every occurrence.

### `severity` and `conformance` answer different questions

`severity` is what wacz-validator does about a violation; `conformance` is what the
specification asks for. **Filtering on one is not a substitute for the other.**

Issues counted across every specimen of the corpus at tag `v0.3.0`, validated
with wacz-validator v0.46.2 under the `spec` profile:

| conformance | error | warning | info |
| --- | ---: | ---: | ---: |
| `MUST` | 23 | **15** | 0 |
| `SHOULD` | **1** | 8 | 1 |
| `MAY` / `MUST NOT` | 0 | 6 | 0 |

The two bold cells are why neither column predicts the other.
`datapackage/resources-complete` is a `MUST` reported as a `warning` — an
undeclared file in the ZIP does not stop replay. `datapackage/digest` runs the
other way: the spec only says `SHOULD`, but a hash that does not match may mean
the archive was altered, so wacz-validator calls it an `error`.

Note that **`summary.failed` counts `severity` alone** — it never looks at
conformance. An archive can have `failed: 0` and still violate a `MUST`. If you
need the conformance view, read it off the issues:

```sh
# What wacz-validator judges to be broken
wacz-validator-validate archive.wacz | jq '[.issues[] | select(.severity == "error")]'

# What the specification requires
wacz-validator-validate archive.wacz | jq '[.issues[] | select(.conformance == "MUST" or .conformance == "MUST NOT")]'

# Where the two disagree — usually the most informative list
wacz-validator-validate archive.wacz | jq '[.issues[]
  | select((.conformance == "MUST" and .severity != "error")
        or (.conformance != "MUST" and .severity == "error"))]'
```

There is no CLI flag for this yet; the report carries both axes and the
filtering is left to the caller.

## What is promised

`validatorVersion` exists so a consumer can detect schema drift rather than guess
at it. It is the release the build came from, read from the git tags when it was
built:

| `validatorVersion` | The build was |
| --- | --- |
| `0.31.0` | the tagged commit, with no uncommitted changes — the release itself |
| `0.31.0+3.gabcdef1` | three commits past `v0.31.0` (`abcdef1`) |
| `0.31.0+dirty`, `0.31.0+3.gabcdef1.dirty` | the same, plus uncommitted changes |
| `unknown` | made where no tag was visible (a shallow clone) |

Only a plain `X.Y.Z` is a release. The rest carries SemVer build metadata (`+…`)
rather than a prerelease (`-…`), which would read as *before* the release.

Reports from builds before 0.31.0 say `0.0.0`, whatever they were built from: the
field then mirrored `package.json#version`, which never moves here — the tags are
the only version.

Within a major version:

- Existing fields keep their meaning and type.
- `rule` identifiers are stable — they are the thing to key on.
- New optional fields may appear. Consumers should ignore what they do not know
  rather than reject the document.

`stats` is best-effort and optional by design: a WARC broken enough to defeat
statistics must not block the report that says so.

## `profile` — the conditions the report was produced under

`profile` is an object with a name and an optional version. Without a pinned
version the `version` key is absent, which is what "any version" looks like.

```json
"profile": { "name": "browserhive", "version": "2.1.0" }
"profile": { "name": "spec" }
```

It is an object rather than a string so that **`name` alone is enough to match
on**. A single string like `"browserhive@2.1.0"` breaks every equality check the
moment someone pins a version.

```sh
jq -r '.profile.name'                    # "browserhive", pinned or not
jq -r '.profile.version // "unpinned"'   # when only the version matters
```

`version` is **what `--profile` claimed**, not something checked against the
archive — see [Profiles](/wacz-validator/profiles/).

## `skipped` — recording what was not looked at

Append a producer version to `--profile` (`browserhive@1.10.0`) and any rule
that cannot judge that version correctly does not run. **That omission is
written down**, in `skipped`:

```json
"skipped": [
  {
    "rule": "warc/recording-complete",
    "reason": "profile-version",
    "range": ">=1.11.0"
  }
]
```

There are three reasons (`reason`):

| `reason` | Why the rule did not run |
|---|---|
| `profile-version` | the producer version appended to `--profile` is outside the rule's range (`range` is given too) |
| `not-declared` | the rule applies only to a WACZ that declares BrowserHive (`browserhive:capture` in `datapackage.json`), and this one does not |
| `multi-wacz-package` | this WACZ is a bundle (see [`members`](#members--the-wacz-files-inside-a-bundle) below) and the rule is for a leaf WACZ |

Like `stats`, the key is absent when there is nothing to report, so a run
without a version, on a WACZ that declares BrowserHive (or under `spec` or `lenient`), has no `skipped` key.

It is explicit rather than omitted because an empty `issues` has two possible
meanings — "looked, found nothing" and "never looked". A consumer that assumes
the first is being misled.

## `members` — the WACZ files inside a bundle

For a WACZ whose `datapackage.json` has `profile: "multi-wacz-package"` (a bundle that stores original WACZ files as
uncompressed entries — the shape of wabac.js and of a Browsertrix collection download), only the bundle rules
(`multi-wacz/*`: each inner entry is present and stored uncompressed, the outer `hash` and `bytes` match it, and it is a
WACZ nested one level only) run on the outside, and the leaf rules are recorded in `skipped` with
`multi-wacz-package`. Each inner WACZ is then validated with the same rules and profile and listed in `members`.

```json
"members": [
  { "name": "a.wacz", "path": "a.wacz", "report": { "source": { "kind": "file", "path": "/…/bundle.wacz#!/a.wacz" }, "summary": { "…": "…" }, "…": "…" } }
]
```

- `report` has the same shape as for a leaf WACZ. Its `source` is the outer source with `#!/<path>` appended, and an
  inner issue's `location.entry` is a path inside the inner WACZ.
- The outer `summary` counts include the inner ones (so the CLI's exit code also catches inner errors). The outer
  `issues` and `rules` do not include the inner ones, so a bundle can have an empty `issues` and a non-zero
  `summary.failed`; the inner issues are in `members[].report.issues`.
- An inner WACZ that opened but could not be read through (a broken local header, for instance) carries `error` (a
  one-line reason) instead of `report`, and counts as 1 in `summary.failed`. The other inner WACZ files are still checked.
- An entry that could not be opened, or was compressed, is not in `members`; the outer `multi-wacz/*` rules report it.
- A leaf WACZ's JSON has no `members` key, and the bundle rules are `excluded` there.

## `rules` — one row per rule

`issues` only says what went wrong. `rules` says what was looked at: every rule
the run was given, in registration order, one row each — including the rules
that did not run.

```ts file="packages/core/src/validate/domain.ts#report-rules"
```

- `outcome` comes from the heaviest issue the rule raised, after the profile has
  rewritten severities. A rule whose warning `lenient` lowers to `info` is
  `noted` there and `warned` under `spec`.
- `excluded` is a rule the profile leaves out by definition
  (`applicability.excludeProfiles` — the BrowserHive rules under `spec`), or a rule for another shape of WACZ
  (`multi-wacz/*` on a leaf WACZ). `skipped` is the same rule as in
  [`skipped`](#skipped--recording-what-was-not-looked-at), with its `reason` (and `range` for `profile-version`).
  Both have all counts at 0.
- The counts add up to `summary.failed`, `summary.warnings` and `summary.info` (for a bundle, together with those of
  `members`).
- In the JSON that wacz-validator prints, `description` (the rule's
  explanation in the requested language) is added, and `docs` is folded to one
  URL per link, the same way as on an issue. A client can show the list without
  a catalogue of its own.

```json
"rules": [
  {
    "rule": "cdxj/warc-offsets",
    "outcome": "failed",
    "counts": { "error": 3, "warning": 0, "info": 0 },
    "conformance": "MUST",
    "descriptionKey": "cdxj/warc-offsets.desc",
    "description": "…",
    "docs": [{ "label": "WACZ 1.1.1 §…", "url": "https://…" }]
  },
  {
    "rule": "browserhive/tls-chain",
    "outcome": "excluded",
    "counts": { "error": 0, "warning": 0, "info": 0 },
    "…": "…"
  }
]
```

```sh
# what was looked at and failed, one line per rule
wacz-validator-validate a.wacz | jq -r '.rules[] | select(.outcome == "failed") | .rule'
# what this run did not look at
wacz-validator-validate a.wacz | jq -r '.rules[] | select(.outcome == "excluded" or .outcome == "skipped") | .rule'
```

## `warcinfo` — what the WARC files say about themselves

A WARC file usually begins with a `warcinfo` record: who wrote the file, with
which software, following which specification. The report carries every
`warcinfo` record it found, with the body read as `application/warc-fields`
lines:

```ts file="packages/core/src/validate/domain.ts#report-warcinfo"
```

- Fields keep the spelling and the order they were written in, repeated names
  included. A value folded onto the next line is joined.
- `vocabulary` says whose name a field is: `dcterms` for a DCMI Metadata Terms
  property (WARC 1.1 lets `warcinfo` and `metadata` bodies use any of them),
  `warc` for one of the seven fields WARC 1.1 defines for `warcinfo`, and
  `null` for anything else. Names are compared without regard to case, as WARC
  1.1 requires. `ref` is the term's URI or the WARC 1.1 section.
- In the JSON the validator emits, a field with a vocabulary also carries
  `label`, the vocabulary's name in the requested language, so a viewer can
  show it without wording of its own.
- Records with structural damage are left out; `warc/record-structure` reports
  the damage. A body that is not `application/warc-fields`, or is larger than
  64 KiB, appears without `fields`.

```json
"warcinfo": [
  {
    "entry": "archive/data-000.browserhive.warc.gz",
    "index": 1,
    "offset": 0,
    "filename": "data-000.browserhive.warc.gz",
    "contentType": "application/warc-fields",
    "fields": [
      { "name": "software", "value": "browserhive/31.0.0", "vocabulary": "warc", "ref": "https://uraitakahito.github.io/warc-specifications/specifications/warc-format/warc-1.1-annotated/#warcinfo", "label": "WARC 1.1 warcinfo field" },
      { "name": "format", "value": "WARC File Format 1.1", "vocabulary": "dcterms", "ref": "http://purl.org/dc/terms/format", "label": "Dublin Core term" },
      { "name": "conformsTo", "value": "https://uraitakahito.github.io/browserhive-warc-spec/1.4.0/", "vocabulary": "dcterms", "ref": "http://purl.org/dc/terms/conformsTo", "label": "Dublin Core term" },
      { "name": "robots-policy", "value": "ignore", "vocabulary": null }
    ]
  }
]
```

Like `stats`, the key is absent when no `warcinfo` record was found.

## Exit codes


The exit code is derived from the report by `exitCodeFor` in
`@wacz-validator/protocol`, shared by the CLI and the TUI so the two cannot disagree.
Deciding from `summary.failed` in your own script is equivalent for the common
case; use the shared helper when the distinction between failure kinds matters.
