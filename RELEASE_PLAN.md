# dcmjs 1.0 Release Plan

Status: **proposal for maintainer review** (September 2026).
Supersedes the plan of 2026-08-07, which assumed work would flow through a
personal fork. This revision reflects two decisions from the September
maintainer discussions: the 1.0 rewrite ([PR #512]) will land as a series of
small, reviewable pull requests rather than one large one, and those pull
requests now go directly to this repository.

[PR #512]: https://github.com/dcmjs-org/dcmjs/pull/512

This document describes the plan in full so that maintainers can review the
process itself before any code moves. Nothing in this document is
self-executing; each step arrives as its own pull request.

---

## 1. The idea, in plain terms

PR #512 delivered the entire 1.0 rewrite at once: 303 files, 144,000 added
lines. The reviewers reasonably said they could not review a change that
large in one sitting.

This plan breaks that change into subsystems, each published as its own
package. Each subsystem is rebuilt from small reviewable pull requests on
its own staging branch, and merges into the `1.0-beta` release branch only
after a maintainer has reviewed it and the automated checks have passed.

The result is the same 1.0 release, but delivered in pieces a human can
review, with each piece individually tested and documented.

## 2. Where things stand

-   `master` is dcmjs 0.52.0, the version published on npm as `latest`.
-   The `1.0-beta` branch exists in this repository, currently identical to
    `master`. It is the assembly point for 1.0: content merges into it piece by
    piece, and each merge can publish a `1.0.0-beta.N` prerelease to npm.
-   The full rewrite lives on the author's fork and remains visible in
    PR #512, which now serves as the map of the total change rather than the
    thing to merge.
-   A detailed review of the rewrite produced 33 findings
    ([review map][review-map]); section 8 describes how each finding is
    routed.
-   The rewrite's author (Abbie Watson) now has write access to this
    repository, so all branches and pull requests described here are created
    here directly.

[review-map]: https://github.com/user-attachments/files/32256059/PR512-REVIEW-MAP.md

## 3. The packages

Today, everything dcmjs can do ships in a single npm package. That includes
things many users never need (FHIR mapping, DICOMDIR reading, video
handling), and bundling them made the library measurably larger for
everyone — about 19–36% larger in the 1.0 draft, depending on the build.

The fix is to split the library into packages that can be installed
independently. A hospital integration project that needs FHIR export
installs the FHIR package; a viewer that only parses images does not pay
for it.

The split below reflects the first review round on this document. The
engines are separated from the data types they operate on: one package
holds the shared building blocks, one holds the readers and writers
dcmjs users run today, and two hold the new streaming reader and writer.
That way a project can adopt the new engines piece by piece while the old
ones keep working unchanged.

| Package                             | What it does                                                                                                                                                                                                                                                                                                                                                 | Where the code is today                                                                                                                                                                                                                  | Published to npm?                                                                                                                                                                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@dcmjs-org/core`                       | The shared building blocks every other package uses: the DICOM value types, tags, buffer views, character-set handling, constants, and the runtime dictionary. No readers or writers live here.                                                                                                                                                              | `ValueRepresentation`, `SplitDataView`, `Tag`, `src/charset/`, `src/constants/`, the runtime dictionary files. Proposed but not settled: `DicomMetaDictionary` (the naturalization rules) — reviewers, please confirm where this belongs | Yes                                                                                                                                                                                                                                              |
| `@dcmjs-org/legacy`                     | The engines dcmjs users run today: the eager whole-file reader and writer, and the async reader. They keep working unchanged, so current projects keep their behavior                                                                                                                                                                                        | `DicomMessage`, `DicomDict`, `AsyncDicomReader`, `BufferStream`, `datasetToBlob`                                                                                                                                                         | Yes                                                                                                                                                                                                                                              |
| `@dcmjs-org/parser`                     | The new reading side: the event-stream contract and the streaming reader that handles files larger than memory. A note on the name: an earlier draft of this document used `@dcmjs-org/parser` for a vendored copy of the dicom-parser tokenizer. That vendored code is dropped from the 1.0 stream entirely; this package is the new reader, not that tokenizer | the reading half of `src/eventStream/`: the event contract, `fromPart10Stream`, and the listeners                                                                                                                                        | Yes                                                                                                                                                                                                                                              |
| `@dcmjs-org/generator`                  | The new writing side: writers that produce DICOM files and DICOMweb JSON from the event stream, including the streaming writer for very large output                                                                                                                                                                                                         | `Part10Writer`, `StreamingPart10Writer`, `DicomWebJsonWriter` in `src/eventStream/`                                                                                                                                                      | Yes                                                                                                                                                                                                                                              |
| `@dcmjs-org/schemas`                    | The machine-readable catalog of DICOM attributes: names, types, and rules, generated from the data dictionary                                                                                                                                                                                                                                                | `src/schema/`, `schema/`, `generate/`, `types/`                                                                                                                                                                                          | Yes                                                                                                                                                                                                                                              |
| `@dcmjs-org/dicomdir`                   | Reads and writes DICOMDIR, the index file on the CDs and USB drives patients receive                                                                                                                                                                                                                                                                         | `src/media/`                                                                                                                                                                                                                             | Yes                                                                                                                                                                                                                                              |
| `@dcmjs-org/encapsulated`               | Wraps encapsulated documents into DICOM instances and unwraps them again — PDF today, with CDA/STL/OBJ/MTL sharing the package as they land                                                                                                                                                                                                                                                                                                | `src/encapsulated/encapsulatedPdf.js`                                                                                                                                                                                                    | Yes                                                                                                                                                                                                                                              |
| `@dcmjs-org/imaging`                    | Lightweight, codec-free image building: turn already-decoded pixels into a conformant image instance, plus JPEG/H.264 header inspection without decoding — the counterpart to the heavier video package | `src/image/buildImageDataset.js`, `src/image/jpegInfo.js`, and the h264 mapping from `src/image/mp4Info.js` | Yes |
| `@dcmjs-org/video`                      | Wraps MP4 video into DICOM instances without re-encoding (Supplement 225), plus MP4 header inspection without decoding; depends on `@dcmjs-org/imaging` for codec-free image building                                                                                                                                                                                                                                              | `src/encapsulated/encapsulatedVideo.js`, `src/image/mp4Info.js`                                                                                                                                                                                    | Yes                                                                                                                                                                                                                                              |
| `@dcmjs-org/media`                      | A convenience package that bundles and re-exports the four bulk-data helpers above (DICOMDIR, encapsulated documents, imaging, video). Those four stay individually installable; media is for projects that want all of them without tracking four names, and it keeps the package list from feeling too granular                                                                     | re-exports of `@dcmjs-org/dicomdir`, `@dcmjs-org/encapsulated`, `@dcmjs-org/imaging`, `@dcmjs-org/video`                                                                                                                                                                           | Yes                                                                                                                                                                                                                                              |
| `@dcmjs-org/fhir`                       | Translates between DICOM and FHIR, the data format U.S. regulations require for patient record access                                                                                                                                                                                                                                                        | `packages/fhir/`                                                                                                                                                                                                                         | Yes                                                                                                                                                                                                                                              |
| `@dcmjs-org/fixtures`                   | The DICOM files used by the test suites, each with documented origin and license                                                                                                                                                                                                                                                                             | scattered today across `test/`, `packages/parser/testImages/`, `examples/data/`                                                                                                                                                          | No (kept private so installs stay small; can be published later if maintainers want)                                                                                                                                                             |
| `@dcmjs-org/tests`                      | Test suites that span several packages at once (integration and equivalence tests)                                                                                                                                                                                                                                                                           | parts of `test/`                                                                                                                                                                                                                         | No                                                                                                                                                                                                                                               |
| `@dcmjs-org/validator`                  | Future: checks datasets against `@dcmjs-org/schemas`. Only a scaffold for now; no working code exists yet                                                                                                                                                                                                                                                        | —                                                                                                                                                                                                                                        | No, until it is real                                                                                                                                                                                                                             |
| `@dcmjs-org/web`                        | Support for DICOMweb, the standard's web API, building on the DICOMweb JSON reading and writing in the engines                                                                                                                                                                                                                                               | stretch goal                                                                                                                                                                                                                             | TBD                                                                                                                                                                                                                                              |
| `dcmjs` (the existing package name) | Becomes a thin wrapper that reproduces today's 0.52 surface: it re-exports `@dcmjs-org/legacy` and `@dcmjs-org/core`, plus the classic extras (structured reports, derivations, adapters, utilities, anonymizer). Exports from the new engines are added as they land, without disturbing the old surface                                                            | root `src/` minus everything above                                                                                                                                                                                                       | During the beta it publishes as `@dcmjs-org/dcmjs`, so a project can try it by changing only the import name. The unscoped `dcmjs` name starts publishing when the team decides it is ready — the first publish does not have to be the first commit |

What happened to the vendored tokenizer: the rewrite carried an adapted
copy of [dicom-parser] as a low-level tokenizer, used while evaluating the
lazy reading approach. Per review, it is dropped from the 1.0 stream
entirely, and the lazy reader with it. The modules built on top of it
(`decodeCore`, the tokenizer-backed `fromPart10`) and their test suites
(about 300 tests) retire too. The equivalence checks that compared the
streaming reader against that tokenizer will instead compare it against
the legacy eager reader, which becomes the single reference
implementation.

[dicom-parser]: https://github.com/cornerstonejs/dicomParser

One practical note on staging: the four engine packages (core, legacy,
parser, generator) share deeply intertwined code today, so the proposal is
to migrate them together on a single staging branch
(`release/1.0-beta-core`) and split them into their package folders at the
end, rather than run four parallel branches over the same files. Reviewers
can object here if they prefer otherwise.

All of these live in this one repository as folders in the existing pnpm
workspace. (pnpm is the package manager this repository already uses; a
"workspace" is its way of holding several packages in one repository so
they can be developed and tested together.)

A note on the scope name: this plan originally hoped for `@dcmjs/`, but
that npm organization is not ours. The packages publish under `@dcmjs-org/`
(matching the GitHub organization); the `@dcmjs-org` npm organization needs
registering by someone with npm account access before the first publish, if
it is not registered already. The owner of the `@dcmjs` name has been
contacted — if it becomes available, the team can reconsider the shorter
scope later; until then every name in this document reads `@dcmjs-org/`.

## 4. The branches

| Branch                       | Role                                                                                                                                                             |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main`                       | The default branch from 1.0.0. Publishes the `@dcmjs-org/*` packages to npm `latest`. Created from `1.0-beta` at general availability.                           |
| `0.x`                        | The old `master`, renamed at general availability. Maintenance line of the unscoped `dcmjs` package (`0.54.x`, fixes only) for critical fixes.                        |
| `1.0-beta`                   | The release branch for 1.0 before general availability. It published `1.0.0-beta.N` prereleases under the npm `beta` tag. Retired when `main` exists.            |
| `release/1.0-beta-<package>` | One staging branch per package — `release/1.0-beta-core`, `release/1.0-beta-fhir`, and so on. Work accumulates here in small steps.                              |

This supersedes the earlier plan's `development` / `release/1.0` naming.

## 5. How a package gets in: the staging protocol

Each package travels the same road:

```
small PRs  ──▶  release/1.0-beta-<package>  ──▶  1.0-beta  ──▶  (at GA)  main
   step by step review              one reviewed merge per package
```

**Small PRs into a staging branch.** Each one needs:

-   Green automated checks (tests on Node 22 and 24, lint, formatting, audit).
-   A conventional-commit title (for example `fix: honor buffer offsets when
reading pooled Node buffers`). The release tooling reads these titles to
    compute version numbers, so they are load-bearing.
-   A short plain-language description: two to four sentences saying what
    changed and why.
-   A budget of roughly 500 hand-written changed lines. Pure file moves
    (`git mv` with no edits) are exempt but must be declared as moves in the
    description, and must sit in their own commits so reviewers and history
    tools can follow the rename.
-   Review: the author may self-merge pure moves and mechanical rewiring.
    Anything that changes behavior or public API needs a second set of eyes.

**One merge per package into `1.0-beta`.** When a staging branch is
complete, a single pull request merges it into `1.0-beta`. This is the PR a
maintainer reviews as "the package," and it carries the full description
package defined by the PR template: a plain-language summary, a worked code
example, links to API documentation, test evidence (suite names, counts,
and a link to the passing CI run), benchmark results on supported Node
versions, a list of breaking changes, and citations for any test files
used. It merges as a merge commit — not a squash — because the release
tooling needs to see the individual conventional commits.

**Keeping staging branches current.** After each package lands in
`1.0-beta`, the remaining staging branches merge `1.0-beta` into
themselves. They are never rebased: rebasing rewrites history that open PRs
point at, which strands reviewers.

## 6. The landing order

The packages land in dependency order — a package does not merge before
the packages it depends on:

| Step | What lands                                                                                                                                                                                    | Why this position                                                                                                                                                                                       |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | This document, plus a trivial "smoke test" PR                                                                                                                                                 | Proves the review pipeline itself works: checks run and report on PRs into `1.0-beta`. PR #512 never had a green check; the first thing to verify is that this repository's checks fire correctly here. |
| 1    | Process documents: PR template, writing style guide, data citation file, release tooling configuration                                                                                        | Sets the standards everything after must meet.                                                                                                                                                          |
| 2    | `@dcmjs-org/fixtures`                                                                                                                                                                             | Test files move first, each gaining a documented origin and license, because every later package's tests load them.                                                                                     |
| 3    | `@dcmjs-org/schemas`                                                                                                                                                                              | Nearly self-contained; nothing else in `src/` imports it.                                                                                                                                               |
| 4    | Green regression tests onto `release/1.0-beta-core`                                                                                                                                           | The subset of the rewrite's test bank that already passes against today's code lands first, as safety netting before anything moves — see section 7.                                                    |
| 5    | The 33 review findings, fixed one PR each, then the engine packages (`@dcmjs-org/core`, `@dcmjs-org/legacy`, `@dcmjs-org/parser`, `@dcmjs-org/generator`), each code slice arriving with its tests            | The heart of the release. The four engines migrate together on one staging branch and split into package folders at the end (see the staging note in section 3).                                        |
| 6    | `@dcmjs-org/dicomdir`, `@dcmjs-org/encapsulated`, `@dcmjs-org/imaging`, `@dcmjs-org/video` (which depends on imaging), then the `@dcmjs-org/media` bundle over them; `@dcmjs-org/fhir` (FHIR provides additional JSON schema to support and extend DicomWeb functionality) | Independent of each other once the engines exist; can proceed in parallel. Imaging lands with/just before video, which depends on it. The media bundle lands after its constituents.                                                                         |
| 7    | The `@dcmjs-org/dcmjs` wrapper                                                                                                                                                                    | Reproduces the 0.52 surface from legacy + core; includes a bundle-size check against 0.52; the new engines are subpath imports (see "Step 7: the wrapper package" below).                             |
| 8    | `@dcmjs-org/tests`, `@dcmjs-org/validator` scaffold                                                                                                                                                   | Cross-package suites and the placeholder for future validation work.                                                                                                                                    |

Step 8 landed before step 7. The wrapper (step 7, PR #595) is the last
feature PR into `1.0-beta`. After it, `1.0-beta` takes only build fixes and
at most one TypeScript fix. Then the beta testing starts, and after the
testing the release is 1.0 (section 10). The beta testing checks the
export layout of WRAP-USR-1 and WRAP-USR-3.

### Step 7: the wrapper package

The root package `@dcmjs-org/dcmjs` is the package that a 0.52 user
installs. This section holds its requirements. Change a user requirement
(WRAP-USR-n) only when it describes the behaviour wrongly, or when the
intended user-facing behaviour changes, and name the change in the pull
request; the implementation requirements (WRAP-IMP-n) can change freely.

#### § User requirements

-   **WRAP-USR-1** The default export of `@dcmjs-org/dcmjs` has exactly the
    top-level names of dcmjs 0.52.0 (`data`, `sr`, `adapters`,
    `derivations`, `normalizers`, `utilities`, `anonymizer`, `async`,
    `constants`, `DICOMWEB`, `log`). Each 0.52 namespace keeps every 0.52
    name; a namespace can add names. A 0.52 user changes only the import
    name.
-   **WRAP-USR-2** What a user loads for the default entry stays at most
    ×1.06 of the same 0.52.0 bundle: `build/dcmjs.js` (UMD), and the bundle
    that an application bundler gives for `build/dcmjs.es.js` (ESM) with the
    `@dcmjs-org/*` packages that it imports.
-   **WRAP-USR-3** The new engines are available only through subpath
    imports, never on the default export:
    `@dcmjs-org/dcmjs/eventStream` (the event-stream contract, sources,
    writers and the `DicomEventStream` facade), `@dcmjs-org/dcmjs/media`
    (DICOMDIR), `@dcmjs-org/dcmjs/encapsulated` (PDF and video),
    and `@dcmjs-org/dcmjs/image` (codec-free images). Each subpath gives
    its names as named exports and as the default export; the `media`,
    `encapsulated` and `image` subpaths have the names of the dcmjs v2
    namespaces. FHIR is preliminary and has no subpath: a user imports the
    separate package `@dcmjs-org/fhir` (a maintainer decision; an earlier
    beta of this branch had a `/fhir` subpath). The subpaths are ES modules
    only: a `require()` of a subpath fails with
    `ERR_PACKAGE_PATH_NOT_EXPORTED`. A
    CommonJS user (`require`) gets the default entry only, from the UMD
    build. jest resolves with the CommonJS conditions too, so a jest user
    maps the default entry to `build/dcmjs.es.js` and each subpath to its
    `build/<name>.es.js` file with `moduleNameMapper` (docs/MIGRATION.md
    gives the config); then all of them share one reader state. Code that
    takes the default entry with `require()` and a subpath with `import`
    has two copies of the reader state (the log level, the `registerTag()`
    entries); such code must use `import` for both.
-   **WRAP-USR-4** `build/dcmjs.js` and `build/dcmjs.min.js` work from a
    script tag with no other file.
-   **WRAP-USR-5** Each subpath works after an install from the registry,
    and also from a built checkout (`pnpm run build`), for example for the
    examples in `EXAMPLES.md` and for `pnpm bench`.
-   **WRAP-USR-6** The default ESM entry, bundled for a browser, loads with
    no `process` global, as 0.52 did.
-   **WRAP-USR-7** In Node, the ESM entries take the log level from the
    `LOG_LEVEL` environment variable when it is a loglevel level (`trace`,
    `debug`, `info`, `warn`, `error`, `silent`, any case, or 0 to 5). Any
    other value gives `warn`, and never stops the import. The UMD builds
    use the level fixed at build time.

#### § Implementation requirements

-   **WRAP-IMP-1** Rollup inlines every dependency into the UMD builds
    (`dcmjs.js`, `dcmjs.min.js`). The UMD builds have the default entry only.
-   **WRAP-IMP-2** The ESM build keeps every `@dcmjs-org/*` import external,
    and `package.json` lists each of those packages in `dependencies`. A
    bundler then resolves one shared copy of `@dcmjs-org/core`, also when
    the app imports it directly. Other dependencies stay inlined, as in
    0.52. The `src/` shims import the package entry (`@dcmjs-org/core`,
    `@dcmjs-org/parser`), not a file in `packages/<name>/src`, so the ESM
    build holds no copy of a runtime package. Four shims that only tests
    use still import a package file, because the package entry does not
    export their names: `src/dicom.packed.js`,
    `src/dictionary.private.data.js`, `src/dictionary.ranges.data.js` and
    `src/core/decodeCore.js`. `test/package-layout.test.js` checks the
    source maps of `build/` (it builds `build/` when it is absent or
    stale), so a build that imports one of them fails.
    `@dcmjs-org/legacy` and `@dcmjs-org/generator` are not runtime
    dependencies: the build inlines their sources (the eager reader and
    writer of `dcmjs.data`, and the event-stream writers). An app that also
    imports one of those packages directly gets a second copy of its
    classes, so `instanceof` does not work across the two copies.
-   **WRAP-IMP-3** One rollup ESM build has five entries: `src/index.js`
    (`build/dcmjs.es.js`), and `src/eventStream.js`, `src/media.js`,
    `src/encapsulated.js` and `src/image.js` (`build/<name>.es.js`). The `package.json` `exports` map gives each
    subpath its file.
-   **WRAP-IMP-4** The 0.52 namespaces come from the legacy `src/`. The
    `eventStream` subpath re-exports `src/eventStream/index.js`. The
    `media`, `encapsulated` and `image` subpaths re-export the namespace
    objects of `@dcmjs-org/media`. The `eventStream` subpath imports
    `src/index.js`, so it shares the reader state of the default entry.
    The wrapper does not depend on `@dcmjs-org/fhir`: `DicomEventStream`
    has no FHIR methods (an earlier beta had `fromFhir()` and `toFhir()`).
-   **WRAP-IMP-5** The code that `dcmjs.es.js` and `eventStream.es.js`
    share is in one chunk, `build/dcmjs.shared-<hash>.js`.
    Each entry file exports only its public names; the chunk is in the
    published `build/` directory, and `exports` does not name it. The size
    check of WRAP-USR-2 bundles `build/dcmjs.es.js` with rollup, its chunks
    and its `@dcmjs-org/*` packages included, and measures the result. The
    check takes the packages from their sources (the `source` condition),
    so it needs no package build; the published `dist/` builds give a
    bundle about 0.4% larger.
-   **WRAP-IMP-6** Each `@dcmjs-org/*` package that the root needs at
    runtime has a `files` list that holds its published entry. Without a
    `files` list, pnpm applies the root `.npmignore`, which excludes `src/`.
    `test/package-layout.test.js` checks this.
-   **WRAP-IMP-7** `@dcmjs-org/core` and `@dcmjs-org/parser` have an
    `exports` map with a `source` condition (`src/`, for the root rollup
    build), `import` (`dist/`, for Node in a built checkout) and `default`
    (`src/`, for jest, which resolves the CommonJS conditions or `main`).
    `publishConfig.exports` replaces the map on publish. Core lists in
    `sideEffects` each module with a top-level side effect; parser has none.
    The UMD output has a fixed indent. `pnpm run build` deletes `build/`
    first, and the ESM build removes the shared chunks of earlier builds, so
    no old chunk is published.
-   **WRAP-IMP-8** Core reads `process.env.LOG_LEVEL` in a `try` block, so
    a missing `process` gives the default level. The value applies only
    when it is a loglevel level (a name, case-insensitive, or 0 to 5, also
    as a string such as "1"); any
    other value, for example "verbose" (winston), gives `warn`, because
    loglevel 1.9 throws for it (pimterry/loglevel#210 proposes
    `log.parseLevel` for this check). The ESM entries import core, so they
    read the variable when they load; the root rollup build replaces the
    expression with the build-time level for the UMD builds.
    `test/core/logLevel.test.js` checks the values, and
    `test/bundle-size.test.js` runs the ESM consumer bundle in a vm with no
    `process` (WRAP-USR-6).
-   **WRAP-IMP-9** `test/compat-052.test.js` checks WRAP-USR-1, and
    `test/bundle-size.test.js` enforces the ceilings of WRAP-USR-2.

**The size ceiling.** The ceiling is ×1.06 of 0.52. It was ×1.05 until
the naturalized-dataset utilities (`setVr`, `setAttribute`,
`setPersonName`, `definePrivateAliases`) joined `dcmjs.data`, which
made the UMD bundle ×1.0504; the maintainer raised the ceiling for them.
The default bundles meet it. The new engines (the streaming reader and
writers, the event-stream facade, and the DICOMDIR, PDF and video
builders) are subpath entries, so the default bundles do not contain them.
The FHIR mapping is not in the wrapper. The legacy `src/` still imports
`@dcmjs-org/core`, so the UMD bundle inlines that package, and the ESM
consumer bundle holds it once.

**Baseline provenance.** `dcmjs@0.52.0` from npm
(<https://registry.npmjs.org/dcmjs/-/dcmjs-0.52.0.tgz>), measured
2026-10-02: `build/dcmjs.js` 1,384,431 bytes, `build/dcmjs.es.js`
1,357,418 bytes, `build/dcmjs.min.js` 709,566 bytes.

**Current measurements**, 2026-10-23, with the subpath entries and the
external `@dcmjs-org/*` imports in the ESM build:

| Bundle | Bytes | Ratio to 0.52 | Ceiling |
| --- | --- | --- | --- |
| `build/dcmjs.js` (UMD) | 1,462,138 | ×1.056 | ×1.06 |
| `build/dcmjs.es.js`, consumer bundle with its packages | 1,412,605 | ×1.041 | ×1.06 |
| `build/dcmjs.min.js` (UMD, minified) | 729,127 | ×1.027 | not enforced |
| `build/dcmjs.es.js` alone | 282 | | |
| `build/dcmjs.shared-<hash>.js` | 589,538 | | |
| `build/eventStream.es.js` | 41,885 | | |
| `build/media.es.js` | 513 | | |
| `build/encapsulated.es.js` | 1,311 | | |
| `build/image.es.js` | 720 | | |

An earlier measurement of the ESM entry (×1.014) counted only the files in
`build/`. That shared chunk held a second copy of `@dcmjs-org/core`, so the
real consumer bundle was 2,017,524 bytes (×1.49).

Earlier states of the wrapper, for the record: with the four v2 engine
namespaces and `eventStream` on the default export, the UMD bundle was
1,841,872 bytes (×1.330); with only `eventStream` on the default export,
it was 1,775,572 bytes (×1.283).

## 7. Tests travel with code, green tests lead

The engine migration keeps the staging branch green the whole way, in two
moves.

First, the part of the rewrite's test bank that already passes against
today's code — several hundred regression tests, mostly pinning fixed
issues — lands ahead of everything, as safety netting. If a later change
breaks 0.52 behavior that was supposed to survive, these tests catch it
immediately.

Second, every piece of code that moves over arrives in the same pull
request as the tests that cover it, green on arrival. A reviewer sees
behavior and proof together, and the branch never carries a deliberately
failing test. (An earlier draft of this document proposed landing the
whole bank first with failing tests marked "pending"; discussion
simplified this to the tests-with-code approach described here.)

## 8. Routing the 33 review findings

The [review map][review-map] from PR #512 lists 33 findings: 12 that can
lose or corrupt data, 19 that produce wrong results, and 2 minor ones.
They are routed as follows:

-   Each finding is fixed in its own small PR on `release/1.0-beta-core`,
    with a regression test beside it, **before** the file moves. Fixing
    before moving keeps each diff on the file paths the review map cites.
-   Findings whose defective code also exists on `master` (0.52) are
    additionally fixed on `master` in small hotfix PRs. Those publish 0.52.x
    patch releases through the existing pipeline, so current users get the
    fixes without waiting for 1.0.
-   Two findings live inside the lazy-reader code that 1.0 removes entirely;
    removal retires them.
-   Two findings are behavior improvements to keep (they move dcmjs closer to
    the DICOM standard); they are documented as intentional changes with
    opt-in compatibility filters, per the review map's own analysis.

A checklist issue tracks all 33 with three columns: finding, fixing PR,
and whether it applies to `master`.

## 9. How publishing works

All packages release together with one shared version number
(`1.0.0-beta.1`, `1.0.0-beta.2`, …). Releasing them in lockstep means
there is never a question of which combination of package versions works
together — a given beta number is one consistent set.

The mechanics, for those who want them:

-   The repository keeps using **semantic-release**, the tool already agreed
    on and already wired into `.github/workflows/publish-package.yml`. It
    reads the conventional-commit titles since the last release and computes
    the next version number.
-   A small script (`scripts/stamp-workspace-versions.mjs`) writes that
    computed version into every publishable package's `package.json`, and
    `pnpm -r publish --tag beta` publishes them all in one pass. pnpm skips
    the private packages automatically and rewrites the internal
    `workspace:*` references between packages into the exact stamped version,
    so the published packages point at each other correctly.
-   `@semantic-release/git` then commits the stamped `package.json` files
    back to the release branch as `chore(release): <version> [skip ci]`, so
    after the first release after this change the version in git is the
    released version (Appendix A). Until then, the root `package.json` on
    `main` shows `0.49.2` and `packages/*` show `0.0.0`.
-   Dependabot security PRs for npm are titled `fix(deps): ...` for
    production dependencies (a patch release on merge) and
    `chore(deps-dev): ...` for dev dependencies (no release), per
    `.github/dependabot.yml`. Dependabot sometimes files a transitive
    dev-only package as production: #677 (`fast-uri`, only via `ajv`) and
    #676 (`@humanfs/node`, only via `eslint`) were `build(deps)`, not
    `build(deps-dev)`. This comes from observed titles, not from the
    Dependabot docs. Before merging a Dependabot PR, run
    `pnpm why -r <package>`. If every path in the output ends in
    `(devDependencies)` or in a private package (`codemods`, `fixtures`,
    `tests`, `validator`), the update reaches no published code: squash
    merge it and edit the commit title in the squash-merge dialog to
    `chore(deps): ...`. Otherwise the merge makes an empty patch release of
    every public package. Retitling the PR is not enough: the repository's
    squash title setting is `COMMIT_OR_PR_TITLE`, and for a PR with one
    commit (every Dependabot PR) GitHub uses the commit title, not the PR
    title. A rebase merge or a merge commit keeps the `fix(deps)` commit, so
    use squash merge. No `@dependabot` comment command changes the title;
    `@dependabot rebase` and `@dependabot recreate` overwrite manual edits.
    See §12 for a setting that makes a PR retitle enough.
-   One git tag per release (`v1.0.0-beta.N`), never per-package tags — the
    version calculator keys off the last tag, and multiple tag families would
    confuse it.
-   During the beta, the `.releaserc.json` told semantic-release that
    `1.0-beta` is a prerelease branch publishing to the npm `beta` channel
    (`{ "name": "1.0-beta", "prerelease": "beta", "channel": "beta" }`).
    Section 10 removes the prerelease entry for `1.0.0`.
    The `prerelease: "beta"` entry is required, not decorative: the branch
    name itself is not a valid prerelease identifier, and without the entry
    the tool refuses to start.
-   **The first release needs a breaking-change commit.** The last tag on
    this lineage is `v0.52.0`, and semantic-release computes the next
    version from the commit types since that tag: a `feat:` commit alone
    yields `0.53.0-beta.1`, a `fix:` alone yields `0.52.1-beta.1`. For the
    first beta to be `1.0.0-beta.1`, the release that triggers it must
    include at least one commit with a `BREAKING CHANGE:` footer (or a
    `feat!:` title). The first package merge into `1.0-beta` carries that
    footer — which is also simply true: 1.0 is the major release. Before
    flipping the publish switch, confirm the computed version with
    `npx semantic-release --dry-run` on `1.0-beta`.

Two points from review discussion, adopted here:

-   The publishing configuration lands early — it is in the very next PR
    after this one (#519) — because getting the beta channel working is a
    top priority. That said, the **first actual publish does not have to
    happen early**: the configuration can sit gated behind the `publish`
    environment while packages move around, and the team flips the switch
    when the layout feels ready.
-   During the beta, the wrapper package publishes under the scoped name
    `@dcmjs-org/dcmjs` rather than touching the real `dcmjs` name. A project
    that wants to try 1.0 changes only its import label; every project
    that does nothing keeps getting 0.52 from npm exactly as before. The
    unscoped `dcmjs` name starts publishing 1.0 builds only when the team
    decides it is ready. Until the wrapper package exists (step 7 of the
    landing order), the repository's root `package.json` — which carries
    the unscoped `dcmjs` name — is marked `"private": true` on this
    lineage, so a recursive publish cannot ship the unscoped name by
    accident. The wrapper PR removes that flag when it renames the root
    surface to `@dcmjs-org/dcmjs`.

## 10. Finishing: general availability

A PR on `1.0-beta` sets the release branches to `0.x` and `main` in
`.releaserc.json` (Appendix A), and makes `publish-package.yml` run on
`main` only (Appendix B). A push of `1.0-beta` to a new `main` branch then
releases `1.0.0` to npm `latest` for every public `@dcmjs-org/*` package.
Later merges into `main` release `1.x` versions. `main` becomes the default
branch, and `master` is renamed to `0.x`. The `0.x` range is `0.54.x`, so
that branch releases only `0.54.N` fixes. A `feat:` commit on `0.x` fails
the publish job. The 0.x releases go to the npm dist-tag `release-0.x` (the
channel of the branch; npm does not permit the dist-tag `0.x`, because it is
a version range), because the unscoped `dcmjs` package publishes 1.x from `main` under `latest`
(`packages/dcmjs`, a re-export of `@dcmjs-org/dcmjs`). semantic-release
cannot use the range `0.x`: it reads the
lower bound from `semver.validRange("0.x")`, which is `<1.0.0-0`, and the
range of the branch becomes empty.

After GA, the 0.x line winds down on the schedule from the earlier plan:
the `0.x` branch for critical fixes, a deprecation notice in the
0.x README, an in-code warning shipped as 0.52.1, and `npm deprecate` on
the pre-1.0 range. The stale npm dist-tags (`vNext`, `dev`) get cleaned up
at the same time.

One deliberate manual step: dist-tag management beyond the publish itself
is not automated. The publish command tags each release with its channel
(`latest` from `main`), but promoting an
existing version to a different channel — and deleting the stale `vNext`
and `dev` tags — is done by hand with `npm dist-tag`. The config's
`npmPublish: false` means semantic-release's own `addChannel` step is a
no-op; wiring an `addChannelCmd` is deferred until there is a real
promotion to perform.

## 11. Deliberately deferred

Named here so their absence is a decision, not an oversight:

-   **Jest modernization.** The test runner setup (one root configuration,
    packages running with `--rootDir ../..`) works and stays. Migrating to
    per-package configurations waits until after GA.
-   **Publishing `@dcmjs-org/fixtures`.** Private for now; shipping ~10 MB of
    binary test files to npm helps no runtime user. Flipping it later is a
    one-line change.
-   **The validator.** Scaffold only. Real validation work gets its own
    design discussion (it is "slice H" in the rewrite's planning documents).
-   **Per-package version numbers.** Lockstep now; revisit after GA if
    packages start moving at genuinely different speeds.

## 12. Actions needed from the repository owner

1. Branch protection on `main` (require PRs and green checks). Warning: a
   rule that requires PRs or status checks on `main` rejects the release
   commit that semantic-release pushes with `GITHUB_TOKEN`, unless the rule
   has a bypass for the release (see the note in Appendix A). The bypass
   can need a GitHub App token or a deploy key on the bypass list.
2. Allow only `main` and `0.x` as deployment branches of the `publish`
   GitHub environment, so the publish workflow may run from them only.
3. Register the `@dcmjs-org` npm organization, if it is not registered
   already (section 3).
4. Configure **OIDC trusted publishing** on npmjs.com for every package
   this plan publishes: on each package's Settings → Trusted publisher,
   register this repository, the `publish-package.yml` workflow, and the
   `publish` environment. npm has announced trusted publishing becomes
   required in 2027, so the workflow uses it from the start — there is no
   `NPM_TOKEN` repository secret to create or rotate. Note the
   chicken-and-egg for *first* publishes: a trusted publisher can only be
   configured on a package that already exists, so the very first publish
   of each new package is done by an owner from a workstation (`npm
   publish --access public` of the stamped package), after which the
   trusted publisher is configured and CI handles every release that
   follows. `scripts/bootstrap-trusted-publishing.sh` does both steps: it
   publishes a `0.0.0-bootstrap.0` placeholder under the `bootstrap` tag
   for each package that does not exist yet, then runs `npm trust github`.
   It finds the root package (`@dcmjs-org/dcmjs`, once it is not private)
   and every non-private package under `packages/`, so run it again after
   a merge that adds a public package, and before the first release that
   includes the wrapper.
5. Clean up the stale npm dist-tags when convenient (section 10).
6. Optional: set the squash merge commit title to the PR title
   (`squash_merge_commit_title = PR_TITLE`, in Settings → General → Pull
   Requests → "Allow squash merging"). The current value,
   `COMMIT_OR_PR_TITLE`, uses the commit title for a PR with one commit, so
   retitling a Dependabot PR does not change the squash commit (section 9).
   With `PR_TITLE`, a PR retitle is enough.

---

## Appendix A — `.releaserc.json`

```json
{
    "branches": [
        { "name": "0.x", "range": "0.54.x", "channel": "release-0.x" },
        "main"
    ],
    "plugins": [
        "@semantic-release/commit-analyzer",
        "@semantic-release/release-notes-generator",
        ["@semantic-release/npm", { "npmPublish": false }],
        [
            "@semantic-release/exec",
            {
                "prepareCmd": "node scripts/stamp-workspace-versions.mjs ${nextRelease.version}",
                "publishCmd": "pnpm -r publish --tag ${nextRelease.channel || 'latest'} --access public --no-git-checks"
            }
        ],
        [
            "@semantic-release/git",
            {
                "assets": ["package.json", "packages/*/package.json"],
                "message": "chore(release): ${nextRelease.version} [skip ci]"
            }
        ],
        "@semantic-release/github"
    ]
}
```

`@semantic-release/git` commits the stamped `package.json` files back to the
release branch, so after the first release after this change the version in
git is the released version. semantic-release pushes that commit with `GITHUB_TOKEN`. GitHub starts no
workflow for a push with `GITHUB_TOKEN`, so the release commit has no CI
checks. The `v<version>` tag points at the release commit. A branch rule
that requires a pull request or a status check on the release branch
rejects the push. The release then stops before the tag and before
`npm publish`. If a release fails after the push of the release commit and
before the tag, do not use "Re-run jobs": the re-run checks out the old SHA,
which is now behind `main`, and semantic-release exits with "The local branch
main is behind the remote one, therefore a new version won't be published."
Push a new commit to `main` instead.

## Appendix B — publish workflow trigger

```yaml
on:
    push:
        branches:
            - main
```

The `0.x` branch has its own copy of this workflow, which runs on `0.x`.

The publish job authenticates to npm with **OIDC trusted publishing**
(the workflow's `id-token: write` permission), not a long-lived token:
each package registers this repository's `publish-package.yml` workflow
and `publish` environment as its trusted publisher on npmjs.com (owner
action 4 in section 12), and provenance comes with it. There is no
`NPM_TOKEN` or `NODE_AUTH_TOKEN` to store or rotate. The job's other
hardening, stated here so it survives review: every action is pinned by
commit SHA, `semantic-release` and its plugins are exact-pinned
devDependencies installed from the lockfile (nothing fetched at release
time), the publish job uses no package-manager cache, and the workspace's
`minimumReleaseAge` is 2880 minutes — newly published dependency versions
must be two days old before they can be installed.

## Appendix C — version stamp script, sketch

About forty lines: read the version from `process.argv[2]`, glob the root
and `packages/*/package.json`, skip any file with `"private": true`, write
the version field, done. Ships with tests in the step-1 PR.
