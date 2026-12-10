# Migrating from dcmjs 0.x

This page describes the 1.0 beta (`@dcmjs-org/dcmjs`) as it stands on the
`1.0-beta` branch. It replaces the migration guide from the earlier 1.0 draft
(PR #512), which described a lazy read core and a byte-faithful write path
that the review removed before anything shipped. If you read that guide,
unlearn it; this page documents only what is on this branch, and every
behavioral claim below names the test suite that pins it.

The short version: the reader and writer you call today are unchanged,
with one exception: `DicomDict.write()` and `DicomMessage.write()` now
encode text in the character set that the dataset declares (see "Text is
written in the declared character set"). The new work, a streaming engine that reads and writes files larger than
memory, sits beside them and runs only when you call it. Three behaviors
changed on purpose to follow the DICOM standard (see
[BREAKING_CHANGES.md](BREAKING_CHANGES.md)), and naturalization changed in
the seven ways described below.

The codemods in [packages/codemods](../packages/codemods/README.md) do the
mechanical part of the upgrade, and report each site that needs a person:

```sh
npx codemod @dcmjs-org/dcmjs-1 --dry-run
```

```js
// the beta and the release both use the package name @dcmjs-org/dcmjs
import dcmjs from "@dcmjs-org/dcmjs";
const { DicomMessage, DicomDict, DicomMetaDictionary } = dcmjs.data;
```

## Reading: no migration

`DicomMessage.readFile` works exactly as in 0.x. The whole buffer goes in,
every value in the file is decoded inside the call, and a parsed
`DicomDict` comes out with the same shape: the same `meta` / `dict` split,
the same uppercase string keys (`"00100010"`), the same
`{ vr, Value, _rawValue }` entries. One difference: an ST, UT or UR value
with a backslash reads as one value
([see below](#behavior-changes-made-for-standard-compliance)).

```js
// 0.x and 1.0 are the same call with the same timing:
const dicomDict = DicomMessage.readFile(arrayBuffer);
const name = dicomDict.dict["00100010"].Value;
```

Error handling needs no change either. Structural errors (a missing `DICM`
marker, malformed framing) and value errors both surface inside `readFile`,
so one `try`/`catch` around the call still catches everything, exactly as
in 0.x.

The read options keep their 0.x semantics: `ignoreErrors`, `untilTag`,
`includeUntilTagValue`, `noCopy`, and `forceStoreRaw`.

There is no `core` option on `readFile`, no `DCMJS_CORE` environment
variable, and no lazy reader in 1.0. An earlier draft of 1.0 re-platformed
reading onto a lazy, decode-on-first-access core; the review removed that
core entirely, so advice written against it (splitting `try`/`catch` into a
structural phase and a value phase, forcing materialization after reading)
applies to nothing in this release.

One new opt-in: `allowMissingHeader: true` accepts files whose 128-byte
preamble and `DICM` marker were stripped by an exporter, and even bare
datasets with no file meta group at all (issue #93). The default stays
strict. Pinned by `test/issues/issue93-missing-preamble.test.js`.

```js
const dicomDict = DicomMessage.readFile(headerlessBuffer, {
    allowMissingHeader: true
});
```

## Editing: no migration

Every element re-encodes on every write, the same as 0.x, so in-place
mutation of a decoded value still works:

```js
// Still fine in 1.0, exactly as in 0.x:
dicomDict.dict["00100010"].Value[0] = "Anonymous^Patient";
dicomDict.dict["00080008"].Value.push("DERIVED");
```

The earlier draft's writer emitted the original source bytes for entries it
considered untouched, which made in-place mutation a silent data-loss
hazard and required edit-by-assignment throughout. That writer left with
the lazy core. `upsertTag`, direct key assignment, and `delete` all work as
they did in 0.x.

## Writing: what is and is not guaranteed

`DicomDict.write()` re-encodes the dataset. The guarantee is round-trip
integrity, not byte identity: reading a file and writing it back yields a
correct DICOM file that parses to the same dataset, with the same element
set and values and byte-identical `PixelData`, but not necessarily the
same bytes on disk (group lengths are recomputed, and encoding details
such as undefined-length framing can differ). Do not assert
`out[i] === src[i]` over a rewrite; that assertion belonged to the earlier
draft's passthrough writer and was removed with it.

What is pinned, and where:

-   Read, naturalize, denaturalize, write, and read again preserves the
    element set, representative values, and `PixelData` bytes, and the
    output size stabilizes across repeated rewrite cycles.
    `test/issues/issue111-roundtrip-integrity.test.js`.
-   Per-VR value round trips across transfer syntaxes.
    `test/lossless-read-write.test.js`.

`writeOptions` keep their 0.x semantics, including
`allowInvalidVRLength` and `fragmentMultiframe`.

### Deflate is now real on write

If the meta group declares the deflated transfer syntax
(`1.2.840.10008.1.2.1.99`), 0.x silently wrote an uncompressed body under
the deflated label, producing non-conformant files. 1.0 writes what the
standard requires (PS3.10 A.5): an uncompressed preamble, `DICM` marker,
and meta group, followed by a raw-deflated (RFC 1951) body. Reading
deflated files worked in 0.x and still works; writing them is what
changed. Pinned by `test/write-deflate.test.js`.

```js
dicomDict.meta["00020010"].Value = ["1.2.840.10008.1.2.1.99"];
const bytes = dicomDict.write(); // body is actually deflated now
DicomMessage.readFile(bytes); // round-trips
```

If a downstream consumer depended on the 0.x bug and read the "deflated"
file without inflating, it now receives a real deflate stream. Either keep
writing plain explicit little endian (set the transfer syntax UID to
`1.2.840.10008.1.2.1` before writing) or teach the consumer to inflate.

## Naturalization: seven changes

Naturalization turns the tag-keyed dict into a keyword-keyed dataset
(`dataset.PatientName` instead of `dict["00100010"]`), and
denaturalization turns it back. Keywords come verbatim from the dictionary
(`test/issues/issue3-keyword-contract.test.js`), and person names
naturalize to component objects that still stringify to the raw PN form
(`test/issues/issue231-pn-accessors.test.js`). The dcmjs surface
(`dcmjs.data.DicomMetaDictionary`) and `@dcmjs-org/core` share one
naturalizer, so these changes apply to both.

Six things changed relative to 0.x:

1. **`_vrMap` now carries entries for elements outside the dictionary.**
   A naturalized dataset has always carried a `_vrMap` side table recording
   the actual VR of elements whose on-wire type was ambiguous. It now also
   records the VR of any element that has no dictionary entry at all, such
   as a private element without a creator, keyed by the element's 8-digit
   hex tag, and the VRs of each private block (change 6). Code that
   iterates or counts `_vrMap` keys sees entries it did not see in 0.x.

2. **Private elements survive the round trip.** In 0.x,
   `denaturalizeDataset` logged "Unknown name in dataset" for an
   unregistered element and dropped it, so naturalize-then-denaturalize
   silently lost private data. It now rebuilds the element from the VR
   recorded in `_vrMap`, so the element survives into the written file.
   Code that compared datasets across a round trip, or counted the keys of
   a denaturalized dataset, now sees elements that 0.x discarded. Pinned by
   `test/issues/issue388-private-tags.test.js` and the issue111 round-trip
   suite.

3. **`registerTag()` keywords denaturalize symmetrically.** In 0.x,
   registering a custom tag taught `naturalizeDataset` its keyword, but
   `denaturalizeDataset` could not map the keyword back and dropped the
   element. Registration is now symmetric: the registry keeps its own
   name index, which `denaturalizeDataset` consults after the standard
   `nameMap`. Reading or naturalizing a dataset never mutates the shared
   `DicomMetaDictionary.nameMap`. In 0.53.3 and 0.54, `registerTag()`
   also added its names to `nameMap`. In 1.0 it does not: use
   `DicomMetaDictionary.entryForName()`, which `tagAsIntegerFromName()`
   and `cleanTags()` also use. `dcmjs.data.registerTag` and
   `dcmjs.data.dictionary` stay available, as in 0.53.3. Two rules
   differ from 0.53.3: a registered name that is the keyword of a
   different tag now throws, and when two tags use one name, the second
   tag keeps its value under its hex tag (REG-U-19, REG-U-20 in
   [specs/registries.md](specs/registries.md)).

4. **The dictionary VM decides between a single value and a list.** In
   0.x, every one-value list collapsed to its value. Now a VM of "1" or
   "0-1" gives a single value (`null` when the value is empty), and any
   other VM keeps the list, also for one value. For example `ImageType`,
   `OperatorsName` and `SpecificCharacterSet` stay lists, and an empty
   `ReferringPhysicianName` is `null` instead of `[]`. A binary VR (OB,
   OW, UN, ...) keeps the list, so `dataset.PixelData[0]` works as before.

5. **No Proxy.** A single-item sequence is now the item object itself,
   with a hidden `[0]` (the item), a `length` of 1 and an iterator. Both
   `seq.Field` and `seq[0].Field` work, and so does `for...of`. The value
   is not an array: `Array.isArray`, `forEach`, `map` and `push` do not
   work on it, and `JSON.stringify` gives the item object. The tag Proxy is
   also gone: the readers and naturalize add the PN value accessors when
   they store a value, and a PN value that you assign is converted at once
   by the PN setter (change 6). A single PN value follows the same rule as
   a single-item sequence: it is the component object, with a hidden `[0]`
   (the object), a `length` of 1 and an iterator, so both
   `ds.PatientName.Alphabetic` and `ds.PatientName[0].Alphabetic` work, and
   `Array.isArray(ds.PatientName)` is false. `ValueRepresentation.addTagAccessors`
   remains on the dcmjs surface as a no-op. Pinned by
   `test/issues/issue218-single-item-sq.test.js` and
   `test/core/naturalizeDataset.test.js`.

6. **Private elements group by reserved block.** A private creator
   (gggg,00xx) reserves the elements (gggg,xx00-xxFF) (PS3.5 7.8.1). The
   creator and its elements now naturalize to one key,
   `` `${gggg}:${creator}` ``, and the element number within the block
   is the key `xEE`:

    ```js
    dataset["0029:ACME"]; // { creator: "ACME", reservedBlock: 0x10, x01: ["a"] }
    dataset._vrMap["0029:ACME"]; // { x01: "LO" }
    ```

    - The 8-digit hex tags (`dataset["00290010"]`, `dataset["00291001"]`)
      remain as non-enumerable aliases. A read works as before, and a write
      to an element alias goes to the block. The creator alias is read-only:
      a write to it throws `TypeError` in strict-mode code. A `delete` of an
      element alias still removes the element from the written output, and a
      `delete` of the creator alias removes the whole block, so code that
      removes private tags by hex key keeps working, through
      `denaturalizeDataset` and through `fromNaturalized`. A delete always
      wins, also over a later write into the block; set a value on the
      deleted hex name to add the element again. `deepCloneInstance`
      keeps the aliases and the deletes. Another copy of the dataset (an
      object spread, JSON) does not keep such a delete, so delete in the
      block (`delete dataset["0029:ACME"].x01`) when you copy the dataset
      that way.
      `Object.keys` and `JSON.stringify` no longer show the hex keys.
    - A source that gives one creator two blocks in a group (PS3.5 7.8.1
      does not permit this) gets one merged block and a warning.
    - A line break in a creator is the text `\n` (or `\r`) in the block key:
      the creator `"AC\nME"` gives the key `"0029:AC\\nME"`. The `creator`
      value keeps the line break.
    - At the dict level, `DicomDict#privateBlock()` and `findPrivateBlock()`
      use the same block key and element keys, and choose the block number
      for you. This replaces a hand-written creator element and a fixed
      block number:

      ```js
      // before
      dicomDict.upsertTag("4D430010", "LO", ["ACME 1.0"]);
      dicomDict.upsertTag("4D431001", "CS", ["HYBRID"]);
      // now
      dicomDict.privateBlock("4D43:ACME 1.0").set("x01", "CS", ["HYBRID"]);
      dcmjs.data.findPrivateBlock(dict, "4D43:ACME 1.0")?.get("x01").Value;
      ```
    - A `registerTag()` keyword for a private tag is a non-enumerable alias
      on the dataset and in the block. A private dictionary keyword (for
      example `CSAImageHeaderInfo`) is an alias in the block only.
    - A private element without a creator keeps its hex tag as the key.
    - A private or unknown element (no dictionary VM) is a list, also for
      one value, as for VM > 1: `dataset["00311001"]` is `["a"]`, not `"a"`.
      A private or unknown sequence with one item is the array-like item
      object, as for a standard sequence.
    - `denaturalizeDataset` accepts the block form and the hex-tag form. It
      keeps `reservedBlock` when that block is free in the group, and moves
      the block to the first free xx when it is not.
    - `NaturalizedListener` (`toNaturalized()`) gives the same object as
      `naturalizeDataset`, `_vrMap` included. Its earlier draft keys
      (`"10:ACME"`, `originalTagOffset`) are gone. Its binary values are a
      list of `ArrayBuffer`, as `naturalizeDataset` gives, in place of the
      earlier `{ InlineBinary }` wrapper.
    - A binary element with no value is `null` in both naturalizers, and a
      binary element with values is always a list, also of one value.
    - Both naturalizers take `{ binaryAs: "Uint8Array" }` to give each
      binary fragment as a `Uint8Array` view with no copy. The default stays
      `ArrayBuffer`. In the default mode, `toNaturalized()` copies a fragment
      that is a view into a larger buffer (for example pixel data read from
      Part 10 bytes) to its own `ArrayBuffer`. Before, it kept the view. Use
      `Uint8Array` to avoid the copy for large pixel data.
    - `DicomEventStream.fromNaturalized()` streams a naturalized dataset to
      any sink, for example `Part10Writer`.
    - A PN attribute converts an assigned string at once:
      `dataset.PatientName = "Doe^John"` stores
      `{ Alphabetic: "Doe^John" }`, and `String(dataset.PatientName)` gives
      `"Doe^John"`. Code that compared the attribute with a string after
      the assignment must compare `String(dataset.PatientName)`. The
      setter copies an assigned object, gives `null` (VM 1) or `[]` for
      `""`, and drops an
      empty name between two `\` delimiters. A copy of the dataset (a
      spread, `deepCloneInstance`) has plain values and no setter, and
      `Object.freeze` does not stop a write through the setter.
    - A present element with no `Value`, as DICOMweb JSON gives for an
      empty element, is `[]` for a list VM (for example `ImageType`) and
      `null` for a scalar VM, the same as an empty `Value`. Before, it was
      always `null` from `naturalizeDataset`.
    - A `null` entry in a value list (an empty value in DICOM JSON, or an
      empty DS read as `Value: [null]`) now denaturalizes, and every writer
      writes it as an empty value: empty text for a string VR (before, LO,
      SH, ST, LT, UC and UT wrote the text `null`), an empty name in its
      position for PN, and `0` with a warning for a binary number VR (US,
      SS, UL, SL, FL, FD, UV, AT), which has no empty value. Before,
      `denaturalizeDataset` threw on it. An element with no value (`null`,
      not in a list) is written with zero length, with no warning.
    - `@dcmjs-org/core` and `dcmjs.data` export `setAttribute`,
      `setPersonName` and `setVr` to add or replace an attribute in the
      naturalized form, and `definePrivateAliases`.
    - `@dcmjs-org/core` and `dcmjs.data` export
      `frameDataset(dataset, frameNumber, options)`, the view of one frame
      of an enhanced multi-frame dataset: per-frame functional groups, then
      shared functional groups, then the root (NAT-U-FRAME). It replaces a
      local `combineFrameInstance` merge. [frameDataset.md](frameDataset.md)
      is the usage guide.

    [specs/naturalized-dataset.md](specs/naturalized-dataset.md) gives the
    full rules. Pinned by `test/core/privateBlocks.test.js` and
    `test/issues/issue388-private-tags.test.js`.

7. **Overlay groups naturalize to `OverlaySequence`.** DICOM stores each
   overlay plane in its own group, (6000,xxxx) to (601E,xxxx), and all the
   groups use the same keywords. In 0.50 to 0.52, each flat keyword (for
   example `OverlayRows`) kept the value of the last group only. Now each
   overlay group is one item of `OverlaySequence`, as if the overlays were
   a sequence. The item has the form of a private block, with keywords in
   place of the element keys:

    ```js
    dataset.OverlaySequence[1];
    // { _vrMap: { OverlayData: "OW" }, group: "6002", OverlayRows: 256,
    //   OverlayData: [ArrayBuffer], ... }
    dataset["60020010"]; // 256, a non-enumerable alias of the item value
    ```

    - Read the overlays with
      `for (const overlay of dataset.OverlaySequence || [])`. One overlay
      group gives the array-like item, as for any sequence with one item.
    - `dataset.OverlayRows` and the other flat overlay keywords are no longer
      set. The 60xx hex tags of dcmjs 0.49 and earlier are readable and
      writable again, as non-enumerable aliases. A `delete` of an alias
      removes the element from the written output.
    - `denaturalizeDataset` writes each item into the group that `group`
      gives, and an enumerable 60xx hex key into its group. A flat overlay
      keyword that you set still writes to group 6000.
    - `setAttribute(dataset, "60020010", 256)` sets the item of group 6002.
    - An odd group from 6001 to 60FF is a private group, and no longer gets
      an overlay keyword.

    The rules are NAT-U-OVL in
    [specs/naturalized-dataset.md](specs/naturalized-dataset.md). Pinned by
    `test/core/overlaySequence.test.js`.

## Behavior changes made for standard compliance

Three behaviors changed deliberately because the old behavior violated the
DICOM standard. Each is documented in
[BREAKING_CHANGES.md](BREAKING_CHANGES.md) with the governing section of
the standard and a way forward for code that relied on the old behavior:

-   `DicomMetaDictionary.uid()` now derives UIDs from a real 128-bit
    RFC 4122 UUID, so the integer part is at most 39 digits rather than
    always 39.
-   `Tag.isPrivateCreator()` follows PS3.5 7.8.1: private creators live in
    elements 0x0010 through 0x00FF, and the formerly accepted
    0x0001 through 0x000F range now reads as UN with bytes preserved.
-   The anonymizer's default keyword list is corrected so `cleanTags()`
    actually empties attributes the misspelled list of 0.x before 0.53.3
    silently skipped. 0.53.3 already has the corrected list.

One more behavior change is not a standard violation fix in the list above:
in Explicit VR Big Endian, the readers now give OW, OF, OD, OL and OV
values as little endian words, also
to an `AsyncDicomReader` listener that asks for raw bytes (`expectsRaw`),
and the writers swap them to big endian
([NAT-U-BIN-7](specs/naturalized-dataset.md)). A value that the file
stores as UN, whose dictionary VR is OW, OF, OD, OL or OV, reads as that VR and
also gets the swap. Code that swapped the bytes
of these values itself now gets them swapped two times; remove that swap.

Since 1.1.1, the sync reader and the `fromPart10` readers split a multi-valued
text element that the file stores as UN, when the dictionary VR is AE, AS, DA,
DT, LO, SH, TM or UC. Such a value now reads the same as when the file has the
real VR, and as `AsyncDicomReader` already gave it. For example, a
`DateOfLastCalibration` of `20200101\20210202` that the file stores as UN reads
as two values. Before, it read as one string with the backslash in it, and a
write of that DA value threw `Value exceeds max length`. Code that split
these values itself now gets an array; remove that split.

Since 1.0.1, the readers do not split an ST, UT or UR value on a backslash,
as before for LT. The 0.x line has the same fix (#671). PS3.5 6.2 gives
these VRs one value, and the backslash is part of the text. For example, an `InstitutionAddress` of
`Dept A\Floor 2\Room 10` reads as one string. Before, it read as three
values, and `naturalizeDataset` gave an array. Code that joined these
values again with a backslash can use the string as it is.

Since 1.1.1, the readers read a UN element of undefined length that holds a
sequence (PS3.5 6.2.2) as SQ. The 0.x line has the same fix (#688). Before,
the readers threw an error, or `AsyncDicomReader` gave a UN value. The items
must use Implicit VR Little Endian, also in a Big Endian file. A file that has
the items in Explicit VR is not conformant: `AsyncDicomReader` now throws an
error, and the sync reader reads wrong values and gives no error. A write gives
the element as SQ with undefined length, in the transfer syntax of the output.

## The streaming engine: new and opt-in

Everything above concerns the classic whole-buffer engine, which remains
the default and the only thing `DicomMessage.readFile` uses. The new
engine lives in the `@dcmjs-org/dcmjs/eventStream` subpath and runs only
when called. It reads
a file the way you read a book, one piece at a time, instead of
photocopying the whole book first, so the same code that handles a 500 KB
slice handles a multi-gigabyte video instance in bounded memory.

```js
import { DicomEventStream } from "@dcmjs-org/dcmjs/eventStream";

const dataset = await DicomEventStream.fromPart10Stream(
    fs.createReadStream("large-file.dcm")
).toNaturalized();
```

`DicomEventStream` accepts buffers, Node read streams, WHATWG
`ReadableStream`s, async iterables, parsed datasets, and DICOMweb JSON,
and produces naturalized datasets, DICOMweb JSON, `{ meta, dict }` trees,
or Part 10 bytes. `StreamingPart10Writer` is the incremental writing side.
[EXAMPLES.md](../EXAMPLES.md) walks through all of it against real files,
including the memory measurements. `AsyncDicomReader` also remains
available, unchanged in how you call it.

Nothing routes through this engine implicitly. A project that never
imports `@dcmjs-org/dcmjs/eventStream` runs the same code paths it ran on 0.x, give
or take the fixes and the deliberate changes listed above.

## Package names

This branch splits the repository into workspace packages under the
`@dcmjs-org` scope: `@dcmjs-org/core` (shared value types and the
dictionary), `@dcmjs-org/legacy` (the eager reader and writer you call
through `dcmjs.data`), `@dcmjs-org/parser` (the streaming reading side),
and `@dcmjs-org/generator` (the streaming writing side). Application code
does not need to import them directly.

**FHIR is preliminary.** The DICOM-to-FHIR mapping is the separate
package `@dcmjs-org/fhir`, and the wrapper does not re-export it as a
subpath. Import `@dcmjs-org/fhir` directly. Its options and output can
change in a minor release. `DicomEventStream` has no FHIR methods (an
earlier beta had `fromFhir()` and `toFhir()`). Give the result of
`toNaturalized()` to `toFhir()` of `@dcmjs-org/fhir`.

The `dcmjs` package surface is the wrapper `@dcmjs-org/dcmjs`. It
reproduces the 0.x surface, so a project can try 1.0 by changing only the
import name (`npm install @dcmjs-org/dcmjs`). The unscoped `dcmjs` package
publishes 1.x too: each of its entries re-exports the same entry of
`@dcmjs-org/dcmjs`. A project that keeps the name `dcmjs` gets 1.x when its
version range allows 1.x (`^1.1.0`). A range such as `^0.54.0` stays on 0.x.
The 0.x line publishes under the npm dist-tag `release-0.x`, and
`dcmjs@0.x` installs it as a version range. An unversioned script tag
(`https://unpkg.com/dcmjs`) loads the 1.x UMD build from 1.1.0, with the
same global `dcmjs`; use `https://unpkg.com/dcmjs@0.x` to stay on 0.x.

The new engines are subpath entries, and they are ES modules only:
`@dcmjs-org/dcmjs/eventStream`, `/media`, `/encapsulated` and `/image`.
A `require()` of a subpath fails with
`ERR_PACKAGE_PATH_NOT_EXPORTED`. jest resolves with the CommonJS
conditions, so it does not find a subpath, and it gives the UMD build for
the default entry. Map the default entry and each subpath to its ESM file
in the jest config, so that all of them share one copy of the reader state:

```js
// jest.config.js
moduleNameMapper: {
    "^(@dcmjs-org/dcmjs|dcmjs)$":
        "<rootDir>/node_modules/@dcmjs-org/dcmjs/build/dcmjs.es.js",
    "^(@dcmjs-org/dcmjs|dcmjs)/(eventStream|media|encapsulated|image)$":
        "<rootDir>/node_modules/@dcmjs-org/dcmjs/build/$2.es.js"
},
transformIgnorePatterns: ["/node_modules/(?!@dcmjs-org)"]
```

The build files are ES modules, so jest must transform them: use a
project-wide `babel.config.js` with `@babel/preset-env`. A `.babelrc` does
not apply to files in `node_modules`.

Use `import` for the default entry
too when you use a subpath: a `require()` of the default entry loads the
UMD build, which has its own copy of the reader state (the log level,
`registerTag()` entries).

The ESM entries read the `LOG_LEVEL` environment variable when they load:
a loglevel level (`trace`, `debug`, `info`, `warn`, `error`, `silent`, in
any case, or a number from `0` to `5`) applies, and any other value gives
`warn`. The UMD builds use the level
fixed at build time.

## Byte stream constructors take an options object

`ReadBufferStream` and `WriteBufferStream` take one options object, and
little endian is the default byte order (DICOM retired big endian):

```js
// 0.x
new ReadBufferStream(buffer, true, { start, stop, noCopy, clearBuffers });
new WriteBufferStream(4096, true);
// 1.0
new ReadBufferStream(buffer, { start, stop, noCopy, clearBuffers });
new WriteBufferStream({ defaultSize: 4096 });
new WriteBufferStream({ littleEndian: false }); // big endian
```

The 0.x positional form still works, keeps all of its arguments and its
0.x byte order (a missing or `null` byte order is big endian, as in 0.x),
and logs one warning for each class. These calls were big endian in 0.x
and are little endian now:

-   `new BufferStream()` (the default of `isLittleEndian` is now `true`).
-   `new ReadBufferStream(buffer)` with no options.
-   `new WriteBufferStream()` with no argument. An explicit
    `new WriteBufferStream(undefined)` is the 0.x form and stays big
    endian.
-   The child stream of `BufferStream.more()`.
-   `new DeflatedReadBufferStream(stream)`: 0.x read `stream.littleEndian`,
    a property that does not exist, so it was big endian.

The dcmjs readers and writers set the byte order of each element
themselves (`setEndian` before they read or write), so their output does
not change. Code outside dcmjs that reads from one of these streams
without `setEndian` gets little endian now.
[specs/registries.md](specs/registries.md) (REG-U-16, REG-U-17) gives the
rules.

## Text is written in the declared character set

In 0.x, `DicomDict.write()` and `DicomMessage.write()` wrote every text
value as UTF-8 bytes, also when the dataset declared a different Specific
Character Set (0008,0005). The file then had text that did not agree with
its declaration. In 1.0, these two calls delegate to `writePart10`, which
encodes the text of a dataset or sequence item with its declared
character set, for example `0xE9` for `é` in `ISO_IR 100`. (The 1.0
writers `writePart10`, `Part10Writer` and `StreamingPart10Writer` are new
and behave the same way.) A character
that a single-byte character set cannot hold stops the write with an
error, unless `writeOptions.ignoreErrors` is set; then the writer writes
`?`. `ISO_IR 100`, an empty (0008,0005) and `ISO 2022 IR 6` use the
windows-1252 table that the read uses, so `€` and the other characters at
0x80 to 0x9F write without an error. A dataset with no (0008,0005), and a
dataset that a read gave (the read changes the value to `ISO_IR 192`),
still write UTF-8. The multi-byte
and ISO 2022 character sets still write UTF-8, with a warning.

`registerCharacterSet(term, { label, createDecoder, encode })` adds a
defined term, for example a vendor spelling, for read and write.
`Vrs`/`registerVr` and `SopClasses`/`registerSopClass`/`sopClassName` are
the VR and SOP class registries; the 0.x lists and maps
(`singleVRs`, `BINARY_VRS`, `DicomMetaDictionary.sopClassUIDsByName`,
`sopClassNamesByUID`) keep their members and their property access.
`singleVRs` also has ST, UT and UR since 1.0.1, as in 0.x since #671 (see
[Behavior changes](#behavior-changes-made-for-standard-compliance)).
[specs/registries.md](specs/registries.md) gives the rules.

An OL, OV or SV element now reads and writes with its own VR, not `UN`:
code that matched `vr === "UN"` for such a tag must match `"OL"`, `"OV"` or
`"SV"`. An SV value reads as a BigInt, as a UV value does. In DICOM JSON
from `DicomWebJsonWriter`, an SV or UV value is a Number, or a decimal
string when the value is not a safe integer.

## What needs no migration, in one list

-   `DicomMessage.readFile`: same call, same eager decode, same error
    timing, same options.
-   `DicomDict`: same `meta` / `dict` shape, `upsertTag`, `write()`.
-   Editing: in-place mutation, assignment, `delete`, all as in 0.x.
-   Naturalized dataset shapes: keywords, person-name accessors,
    `InlineBinary` / `BulkDataURI` passthrough. (Single-item sequences
    and the single-value collapse changed; see "Naturalization".)
-   `DicomMessage.read` and `DicomMessage.readTag`: still present, still
    deprecated, still warning.
-   The `DICOMWEB` class, structured reports, derivations, utilities:
    untouched by the engine work on this branch.
-   Normalizers: same API, with three changes to the multiframe output:
    -   A one-item `SharedFunctionalGroupsSequence` becomes that item, with
        list accessors. `[0]` still works; `Array.isArray` gives `false`.
    -   An existing `FrameContentSequence` stays. (0.x replaced the one of
        item 1.)
    -   A short per-frame sequence is filled to `NumberOfFrames`. An empty
        shared or per-frame array counts as missing.
-   `adapters`: still exported by `@dcmjs-org/dcmjs` and unchanged, but
    deprecated. The adapters moved to `@cornerstonejs/adapters`; import
    them from there. The `packages/*` libraries do not export them.
