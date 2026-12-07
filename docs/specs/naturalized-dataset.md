# Naturalized dataset specification

## Scope

This specification defines the naturalized dataset of dcmjs 1.0: the
keyword-keyed JavaScript object that applications read and edit in place of
the tag-keyed DICOM JSON model. It covers the keys, the value shapes, the
`_vrMap` side table, private data elements, the overlay groups, the
historical names, and the conversion back to DICOM.

Two producers make a naturalized dataset, and the two must give the same
object:

- `DicomMetaDictionary.naturalizeDataset(dict)` in `@dcmjs-org/core`, from a
  DICOM JSON dict.
- `NaturalizedListener` in `@dcmjs-org/parser`, from the event stream
  (`DicomEventStream.toNaturalized()`).

Two consumers undo the naturalized dataset:

- `DicomMetaDictionary.denaturalizeDataset(dataset)`.
- `fromNaturalized(dataset, listener)` (`DicomEventStream.fromNaturalized()`),
  which feeds every event-stream sink, for example `Part10Writer`.

The 0.x shapes (the tag Proxy, the collapse of every one-value list) are out
of scope. They stay in `@dcmjs-org/legacy`.

**Change rule.** The two requirement sections below have different change
rules:

- You can change an implementation requirement (`NAT-I-*`) when a better
  approach appears.
- You change a user requirement (`NAT-U-*`) in two cases only: the
  requirement describes the behaviour wrongly, or the intended user-facing
  behaviour changes. An implementation that is inconvenient is not a reason
  to change a user requirement. A change to a user requirement also needs an
  entry in `docs/MIGRATION.md`.

## Terms

| Term | Meaning |
| --- | --- |
| Private group | An odd group number `gggg`. |
| Private creator | The element `(gggg,00xx)`, `xx` from `10` to `FF`. Its value is the creator string (PS3.5 7.8.1). |
| Reserved block | The elements `(gggg,xx00-xxFF)` that the creator `(gggg,00xx)` reserves. `xx` is the block number. |
| Element number | `ee` in `(gggg,xxee)`: the element number within a reserved block (PS3.5 7.8.1 Note). |
| Block key | The key `` `${gggg}:${creator}` `` of a reserved block, for example `"0029:ACME"`. |
| Element key | The key `` `x${ee}` `` of a value in a block, for example `x01`. |
| Alias | A non-enumerable property that gives a second name for a value. |
| Overlay group | An even group `60xx` from `6000` to `60FE`. Each group holds one overlay plane (PS3.3 C.9.2). All the groups use the same keywords. |

All hex digits in keys are uppercase.

## Example

The DICOM JSON dict

```js
{
  "00100010": { vr: "PN", Value: [{ Alphabetic: "Doe^Jane" }] },
  "00080008": { vr: "CS", Value: ["ORIGINAL"] },
  "00290010": { vr: "LO", Value: ["ACME"] },
  "00291001": { vr: "LO", Value: ["a"] },
  "00291002": { vr: "US", Value: [7] },
  "00311020": { vr: "UN", Value: [ArrayBuffer] }
}
```

naturalizes to

```js
{
  _vrMap: {
    "0029:ACME": { x01: "LO", x02: "US" },
    "00311020": "UN"
  },
  PatientName: { Alphabetic: "Doe^Jane" },   // PN accessors: String(v) is "Doe^Jane"
  ImageType: ["ORIGINAL"],                   // VM 2-n keeps the list
  "0029:ACME": { creator: "ACME", reservedBlock: 0x10, x01: ["a"], x02: [7] },
  "00311020": [ArrayBuffer]                  // no creator for block 0x10 of group 0031
  // aliases (non-enumerable):
  //   "00290010" -> "ACME"            (read-only)
  //   "00291001" -> ["0029:ACME"].x01 (read and write)
  //   "00291002" -> ["0029:ACME"].x02 (read and write)
}
```

A private value is a list (NAT-U-VAL-4). An assigned PN string converts:
`dataset.PatientName = "Doe^John"` stores `{ Alphabetic: "Doe^John" }`.

## § User requirements

### NAT-U-KEY — keys

- **NAT-U-KEY-1.** A standard attribute has its dictionary keyword as its
  key, for example `PatientName`.
- **NAT-U-KEY-2.** An attribute that has no dictionary entry and is not in
  a reserved block has its 8-digit hex tag as its key, for example
  `"00311020"`.
- **NAT-U-KEY-3.** An attribute that `registerTag()` registered has the
  registered keyword as its key, unless it is in a reserved block
  (NAT-U-PRIV-6).
- **NAT-U-KEY-4.** The keys `_vrMap` and `_meta` are reserved. They are not
  attributes.

### NAT-U-VAL — values

- **NAT-U-VAL-1.** An attribute whose dictionary VM is `1` or `0-1` has a
  single value. When the element is present and empty, the value is `null`.
- **NAT-U-VAL-2.** An attribute with any other VM has a list, also for one
  value. When the element is present and empty, the value is `[]`. A
  present element with no `Value` (DICOM JSON leaves it out) is empty, in
  both producers.
- **NAT-U-VAL-3.** A scalar-VM attribute with more than one value keeps the
  list.
- **NAT-U-VAL-4.** An attribute with no dictionary VM (a private or unknown
  element) follows NAT-U-VAL-2, as for VM > 1: a list, also for one value,
  and `[]` when the element is present and empty. A binary VR follows
  NAT-U-BIN-1, and a sequence follows NAT-U-SQ-1.
- **NAT-U-VAL-5.** A PN value is the component object
  (`{ Alphabetic, Ideographic, Phonetic }`), or a list of them. `String()`
  of the value gives the DICOM PN string. A PN attribute of a dataset or
  item has a converting setter: an assigned PN string (`"Doe^John"`,
  `"A^B\C^D"`), component object or list is stored in the component form,
  as one object for a VM of 1 and as a list otherwise. An assigned
  `undefined` stays `undefined`, so denaturalize omits the attribute.
  - A single component object is array-like, by the rule of a single-item
    sequence (NAT-U-SQ-1): `pn[0] === pn`, `pn.length` is 1, and `for...of`
    gives it once. `Array.isArray(pn)` is false. So the 0.x form
    `ds.PatientName[0].Alphabetic` keeps working.
  - The setter copies an assigned object, gives `null` (VM 1) or `[]` for
    `""`, and drops an empty name between two `\` delimiters.
  - A private PN element with no creator has the setter too. A PN element in
    a block converts through its alias (NAT-U-SET-2).
  - A copy of the dataset (a spread, `deepCloneInstance`) has plain values
    and no setter.
- **NAT-U-VAL-6.** An absent element has no key.
- **NAT-U-VAL-7.** A read of an LT, ST, UT or UR element gives one value. A
  backslash in the value is text, not a value delimiter (PS3.5 6.2). The
  rule holds for each reader, and for the naturalized value.

### NAT-U-SQ — sequences

- **NAT-U-SQ-1.** A sequence with one item (and a VM of 1, or no dictionary
  VM) is the item object, made array-like: it has non-enumerable `[0]` (the
  item), `length` (1) and an iterator. `seq.Field`, `seq[0].Field`,
  `seq.length === 1` and `for...of` work on it, so code that treats a
  sequence as an array keeps working. `Array.isArray(seq)` is false.
  `deepCloneInstance` keeps this shape. A spread or JSON copy of the item
  does not.
- **NAT-U-SQ-2.** A sequence with more items is a list of item objects.
- **NAT-U-SQ-3.** Each item is a naturalized dataset with its own `_vrMap`
  and its own reserved blocks.

### NAT-U-BIN — binary values

- **NAT-U-BIN-1.** A binary VR (OB, OW, OD, OF, OL, OV, UN) keeps a list of
  its fragments or frames, so `dataset.PixelData[0]` works. This includes a
  list of one, and a list of values that are not bytes (for example a UN
  element with a string `Value`). A binary element with no value is `null`,
  not `[]`, in both producers. No value includes a value whose fragments
  all have zero bytes, as a Part 10 reader gives for an empty element. A UN
  element that holds a sequence is the exception (NAT-U-BIN-6).
- **NAT-U-BIN-2.** By default, each fragment or frame is an `ArrayBuffer`
  that holds only the bytes of that fragment. So
  `new Uint16Array(dataset.PixelData[0])` reads the samples, as in 0.x.
- **NAT-U-BIN-3.** With the option `binaryAs: "Uint8Array"` (on
  `naturalizeDataset` and on `NaturalizedListener` / `toNaturalized`), each
  fragment or frame is a `Uint8Array` over the source bytes, and the
  producer copies no bytes. The caller must read a typed view with
  `new Uint16Array(u8.buffer, u8.byteOffset, u8.byteLength / 2)`.
  `new Uint16Array(u8)` converts each byte to one element.
- **NAT-U-BIN-4.** A value that is a reference keeps the reference:
  `{ BulkDataURI }`, or `{ InlineBinary }` when `naturalizeDataset` reads a
  DICOM JSON element that has `InlineBinary` and no `Value`.
- **NAT-U-BIN-5.** The writers accept an `ArrayBuffer`, any view (at any
  offset), or `{ InlineBinary }` for each fragment.
- **NAT-U-BIN-6.** A UN element in an explicit VR file that holds a sequence
  (PS3.5 §6.2.2) reads as a sequence (VR `SQ`, a list of items), with the
  same result from each reader. The rule applies only to a tag that the
  dictionary does not know, or that the dictionary gives as `SQ`. Any other
  UN value keeps its bytes (NAT-U-BIN-1). A UN element whose values are all
  item datasets writes as a sequence; a UN element whose values are bytes or
  references (NAT-U-BIN-4) writes as UN.
- **NAT-U-BIN-7.** The bytes of an OW, OF, OD, OL or OV value are in little
  endian order for every transfer syntax, also Explicit VR Big Endian. The
  readers give little endian words, also when a caller asks for the raw value
  bytes, and the writers take little endian words and write the byte order of
  the transfer syntax. A value that the file stores as UN, whose dictionary VR
  is OW, OF, OD, OL or OV, reads as the dictionary VR, and its words are also
  in little endian order.

### NAT-U-VR — the `_vrMap` side table

- **NAT-U-VR-1.** Every naturalized dataset and every item has a `_vrMap`
  object.
- **NAT-U-VR-2.** The user can find the VR of each element whose VR the
  dictionary does not fix:
  - an element with a data-dependent VR (dictionary VR `ox`, `xs`, ...) or a
    VR that differs from the dictionary: `_vrMap[keyword]`;
  - an element with no dictionary entry: `_vrMap[hexTag]`;
  - an element in a reserved block: `_vrMap[blockKey][elementKey]`.
- **NAT-U-VR-3.** `_vrMap` holds no entry for a private creator. A private
  creator is always LO.

### NAT-U-PRIV — private data elements

- **NAT-U-PRIV-1.** A private creator and the elements of its reserved block
  naturalize to one object under the block key
  `` `${gggg}:${creator}` ``. In the key, a line feed in the creator is the
  text `\n`, and a carriage return is the text `\r`. The `creator` value
  keeps the real characters. An LO value holds no backslash, so the key
  gives back the same creator.
- **NAT-U-PRIV-2.** The block object holds `creator` (the creator string),
  `reservedBlock` (the source `xx`, as a number) and one element key `xEE`
  for each element of the block. Each of these is enumerable, so the block
  survives `JSON.stringify`.
- **NAT-U-PRIV-3.** The block key holds the group. Two groups that use the
  same creator string at the same `xx` give two different blocks.
- **NAT-U-PRIV-4.** A creator with no elements gives a block with only
  `creator` and `reservedBlock`.
- **NAT-U-PRIV-5.** A private element whose block has no creator keeps its
  8-digit hex tag as its key (NAT-U-KEY-2).
- **NAT-U-PRIV-6.** An element of a reserved block is in its block also when
  `registerTag()` registered a keyword for it. The keyword is an alias
  (NAT-U-HIST-3).
- **NAT-U-PRIV-7.** The producers apply a creator to its block also when the
  creator comes after the block elements in the source.
- **NAT-U-PRIV-8.** The block key is the authority for the creator string.
  When `block.creator` differs from the key, the key wins on write.
- **NAT-U-PRIV-9.** PS3.5 7.8.1 permits one block per creator in a group. When
  a source has the same creator for two blocks of one group, the producers
  merge the two blocks into one block and log a warning. An element number
  that is in both blocks keeps the last value. The other value is lost.
- **NAT-U-PRIV-10.** The creator string has no LO padding (leading spaces,
  trailing spaces and NULs). A creator that the source holds as bytes (UN,
  or DICOM JSON `InlineBinary`) gives the same string as an LO creator. A
  creator value that is not text or bytes (a number, a `{ BulkDataURI }`)
  is no creator: the elements of its block keep their hex tags.
- **NAT-U-PRIV-11.** A caller that builds or reads a DICOM JSON dict (for
  example `DicomDict.dict`, or the dict of `DicomMessage.readFile`) can find
  the block of a creator, and can reserve a block for a creator, by the
  block key of NAT-U-PRIV-1 or by the group and the creator. The caller
  names an element by its element key `xEE` or by its number. The caller
  never chooses the block number:
  - A find gives the block that the dict holds for that creator, or nothing.
    The creator match follows NAT-U-PRIV-10.
  - A reserve gives the block that the dict holds for that creator. When
    the dict holds none, the reserve writes the creator at the first `xx`
    from `10` to `FF` that has no creator and no element in its range.
  - The block gives its block key, its creator and its `reservedBlock`, as
    the naturalized block does (NAT-U-PRIV-2).
  - An even group, a block key with a wrong form, an element number out of
    `00`–`FF`, an empty creator, and a creator of more than 64 characters
    give an error. A group with no free `xx` gives an error.

### NAT-U-HIST — historical names

- **NAT-U-HIST-1.** The 8-digit hex tag of each element of a reserved block
  stays readable on the dataset, for example `dataset["00291001"]`. A write
  to that name changes the value in the block.
- **NAT-U-HIST-2.** The 8-digit hex tag of each private creator stays
  readable on the dataset, for example `dataset["00290010"]`. It is
  read-only.
- **NAT-U-HIST-3.** A `registerTag()` keyword of a block element is readable
  and writable on the dataset and in the block.
- **NAT-U-HIST-4.** A private dictionary keyword of a block element, for
  example `CSAImageHeaderInfo` for `(0029,"SIEMENS CSA HEADER",10)`, is
  readable and writable in the block only. The dataset does not get that
  name, because different creators use the same names.
- **NAT-U-HIST-5.** The historical names are not enumerable. `Object.keys`,
  `for...in`, `JSON.stringify` and the denaturalizers do not see them.
  `"00291001" in dataset` is true.
- **NAT-U-HIST-6.** `deepCloneInstance` keeps the historical names on each
  dataset level, and it keeps the deletes of NAT-U-HIST-7: the clone does
  not hold a deleted element or block. A copy that keeps only enumerable
  properties (JSON, an object spread) does not keep the historical names,
  and it does not keep the deletes: its blocks still hold a deleted
  element. `definePrivateAliases(dataset)` from `@dcmjs-org/core` adds the
  names again. To remove an element from a dataset that you copy that way,
  delete it in the block: `delete dataset[blockKey].xEE`.
- **NAT-U-HIST-7.** A `delete` of an element alias on the dataset (the hex
  tag or the `registerTag()` keyword) removes that element from the output
  of `denaturalizeDataset` and of `fromNaturalized`. A `delete` of a creator
  alias removes the creator and every element of its block. So code that
  removes private tags by hex key (de-identification) continues to remove
  them. A delete always wins: the element is left out whatever value the
  block holds at the write, also after a rewrite of the value or a
  replaced block object. A deleted alias stays deleted, also after a call
  of `definePrivateAliases`. To add the element again, set a value on the
  deleted name: that value is a new flat element (NAT-U-RT-1). The block
  object keeps the deleted value until the write; `delete
  dataset[blockKey].xEE` removes it from the naturalized dataset too.
- **NAT-U-HIST-8.** An alias reads and writes the block that the dataset
  holds under the block key when the alias is used, also after the user
  replaces the block object. After the user deletes the block key, a write
  to an element alias makes a flat element with the VR that the block had
  for that element.
- **NAT-U-HIST-9.** On an `Object.create` child of a dataset, an inherited
  alias reads the block that the child holds under the block key (its own
  block, or the block of the parent). A write through an inherited alias,
  a PN setter or `setVr` changes the child only: the child gets its own
  copy of the block, its own PN attribute, or its own `_vrMap`. The parent
  and the other children do not change. The child's copy of a block keeps
  the deletes of the parent (NAT-U-HIST-7): a deleted element stays out of
  the copy, and a write under a deleted creator makes a flat element on
  the child, as it would on the parent.

### NAT-U-OVL — overlay groups

The overlay groups use the same keywords, so a flat keyword can hold the
value of one group only. The overlay groups naturalize as if they were a
sequence. Each item has the form of a private block (NAT-U-PRIV-2), with a
keyword in place of each element key, and the hex tags stay readable as
for a private block (NAT-U-HIST).

- **NAT-U-OVL-1.** The elements of all overlay groups of a dataset
  naturalize to the key `OverlaySequence`. It holds one item for each
  overlay group, in the order of the groups.
- **NAT-U-OVL-2.** The item holds `group`, the 4-digit uppercase hex group
  of the source (for example `"6002"`), and one keyword key for each element
  of the group (for example `OverlayRows` for `(6002,0010)`). `group` is not
  an attribute, as `creator` and `reservedBlock` of a block are not
  attributes. Each of these is enumerable.
- **NAT-U-OVL-3.** The item has its own `_vrMap` (NAT-U-VR-2), for example
  `_vrMap.OverlayData` is `"OW"`. The values follow NAT-U-VAL and NAT-U-BIN.
- **NAT-U-OVL-4.** `OverlaySequence` follows NAT-U-SQ-1 and NAT-U-SQ-2: one
  overlay group gives the array-like item, so
  `dataset.OverlaySequence.OverlayRows` and
  `dataset.OverlaySequence[0].OverlayRows` give the same value.
- **NAT-U-OVL-5.** A naturalized dataset holds no flat overlay keyword and
  no enumerable `60xx` hex key from the source. The 8-digit hex tag of each
  element of an item stays readable on the dataset, for example
  `dataset["60023000"]` gives the `OverlayData` of the item of group
  `6002`. A write to that name changes the value in the item. When the
  dataset no longer holds an item for that group, the write makes a flat hex
  element (NAT-U-OVL-8). The hex tags are not enumerable (NAT-U-HIST-5).
- **NAT-U-OVL-6.** A `delete` of a hex-tag alias removes that element from
  the output of `denaturalizeDataset` and of `fromNaturalized`, as for a
  private element (NAT-U-HIST-7). `deepCloneInstance` keeps the aliases and
  the deletes. To add the element again, set a value on the deleted name.
- **NAT-U-OVL-7.** An odd group from `6001` to `60FF` is a private group
  (NAT-U-PRIV), not an overlay group. Its elements never get an overlay
  keyword.
- **NAT-U-OVL-8.** Each dataset level (the dataset, a sequence item) has its
  own `OverlaySequence`. `denaturalizeDataset` and `fromNaturalized` write:
  - each item into the group that `group` gives. `group` can also be a
    number, for example `0x6002`. An item with no `group` uses group `6000`
    + 2 × its index. An item whose `group` is not an overlay group is
    skipped with a warning. An item attribute that is not an overlay
    attribute is skipped with a warning.
  - each enumerable overlay hex key (for example `dataset["60043000"]`, the
    form of dcmjs 0.49) into its group, with the VR of `_vrMap[hexTag]` or
    of the dictionary. An item value wins over a hex key.
- **NAT-U-OVL-9.** A flat overlay keyword that the user sets, for example
  `dataset.OverlayRows`, writes to group `6000`. When an item or a hex key
  gives the same element of group `6000`, the item or the hex key wins.
- **NAT-U-OVL-10.** `setAttribute`, `setVr` and `setPersonName` with an
  overlay hex tag change the item of that group, and add the item when the
  dataset holds none (NAT-U-SET).

### NAT-U-RT — conversion back to DICOM

- **NAT-U-RT-1.** `denaturalizeDataset` and `fromNaturalized` accept the
  block form and the hex-tag form, also in one dataset. A flat hex-tag
  element that has no flat creator and is in the reserved range of a block
  is written in that block (for example an element that the user adds with
  `dataset["00291002"] = ...`). When the block already holds that element
  number, the flat element keeps its own tag, and the block moves.
- **NAT-U-RT-2.** naturalize, then denaturalize, then write, then read gives
  the same private creators, block elements and values as the source.
- **NAT-U-RT-3.** A block keeps its `reservedBlock` when that `xx` is free in
  the group. When the `xx` is not free, the block moves to the first free
  `xx` from `10` to `FF`. The element numbers do not change.
- **NAT-U-RT-4.** For a block element or hex-tag element, denaturalize uses
  the first available VR from `_vrMap`, an explicit DICOM JSON element, the
  dictionary, or the value's shape. A private creator has VR `LO`. A person
  name object or list of person name objects implies `PN`. A plain object or
  list of plain objects that represents sequence items implies `SQ`.
  Explicit DICOM JSON elements and binary references are not sequence items.
- **NAT-U-RT-5.** If a dataset element still has no VR, the default
  (`ignoreErrors: true`) writes `UN` with a warning. Text and numbers become
  bytes in the dataset or item's character set, with values separated by
  `\` and space padding to an even length. `ignoreErrors: false` raises an
  error naming the tag and its private block if applicable. The same option
  applies to nested items. File meta elements cannot use `UN` and are skipped
  with a warning when no VR is available in the default mode.
- **NAT-U-RT-6.** A block with no free `xx` in its group is skipped with a
  warning.
- **NAT-U-RT-7.** A `null` entry in a value list is an empty value, as in
  DICOM JSON (for example the DS `1\\2`, which a reader gives as
  `Value: [1, null, 2]`). Denaturalize keeps it. Every writer (the naturalized
  form, a DICOM JSON dict, the event stream) writes it by its VR:
  - a string VR: an empty value, never the text `null`;
  - PN: an empty name that keeps its position (`[null, "C^D"]` writes
    `\C^D`); the naturalized form holds it as `{}`, and a PN string read
    back drops empty names;
  - a binary number VR (US, SS, UL, SL, FL, FD, UV, and AT, where 0 is the
    tag (0000,0000)), which has no empty value: `0`, with a warning;
  - SQ: an empty item.

  An `undefined` entry beside another entry is a `null` entry. This rule is
  for an entry in a list. These are an element with no value: a value that
  is not a list (`Columns: null`, a DICOM JSON element with no `Value`, or a
  `Value` that is `undefined`, `null` or `""`), an empty list `[]`, and a
  list of only `undefined` entries (`[undefined]`, which a reader can give
  for a zero-length element, issue #417). For every VR, an element with no
  value is written with zero length (an SQ: no items), and with no warning.
- **NAT-U-RT-8.** A DS number, single or in a list, is written in 16
  characters or less. The written value keeps the exponent and the
  significant digits that fit. For example, `3.5163338899999997e-10` is
  written as `3.5163338900e-10`, not cut to `3.51633388999999`. PS3.5
  [Section 6.2, Table 6.2-1](https://dicom.nema.org/medical/dicom/current/output/chtml/part05/sect_6.2.html)
  gives DS "16 bytes maximum" and the characters that DS allows.

### NAT-U-SET — utilities to add or replace an attribute

These utilities are exported from `@dcmjs-org/core`, and from `dcmjs.data`
of `@dcmjs-org/dcmjs` (with `definePrivateAliases`). `length` is the value
count: 1 stores a single value (`null` for no value), and any other length
stores a list (`[]` for no value), as for VM > 1. Without `length`, the
dictionary VM decides (`PatientID` gives one value), and an attribute with
no dictionary VM is a list.

- **NAT-U-SET-1.** `setAttribute(dataset, key, value, { vr, length })`
  adds or replaces an attribute, for example a private or unknown element.
  A VR other than PN replaces an earlier PN setter with plain data. A
  sequence (`SQ`) stores its items by NAT-U-SQ: `[]` with no item, and the
  array-like item object for one item. A binary VR, also the dictionary
  code `ox` of `PixelData`, stores a list of fragments, or `null` with no
  bytes (NAT-U-BIN-1). Each fragment is an `ArrayBuffer` (NAT-U-BIN-2), or a
  `Uint8Array` with `{ binaryAs: "Uint8Array" }`. A PN VR goes through
  NAT-U-SET-2. The VR goes into `_vrMap` when the dictionary does not fix
  it (NAT-U-VR-2); a dictionary code such as `ox` is not a VR and is not
  recorded.
- **NAT-U-SET-2.** `setPersonName(dataset, key, value, length)` adds or
  replaces a PN attribute in the component form, with the converting setter
  of NAT-U-VAL-5, so a later assignment of a string converts too. For a
  private block element, the alias converts a later string because
  `_vrMap` gives PN for the element.
- **NAT-U-SET-3.** `setVr(dataset, key, vr)` sets the VR of an attribute in
  `_vrMap`, and creates `_vrMap` when the dataset has none.
  `setVr(dataset, blockKey, vr, elementKey)` sets the VR of a block
  element.
- **NAT-U-SET-4.** A key of these utilities can be a keyword, an 8-digit hex
  tag, or a private alias. A hex tag is uppercase, and a hex tag with a
  keyword is that keyword: `"00100020"` sets `PatientID`, and the hex tag of
  a flat `registerTag()` element sets its keyword. A creator alias is
  read-only: `setAttribute` and `setPersonName` on it throw a `TypeError`
  (change the block key to change the creator), and `setVr` on it changes
  nothing (NAT-U-VR-3). A private alias (a hex tag or a `registerTag()`
  keyword of a block element) stores into its block, and the VR goes into
  the block entry of `_vrMap`. A hex tag whose block alias was deleted
  stays a hex key, so a set on it makes a new flat element
  (NAT-U-HIST-7).

### NAT-U-FRAME — the view of one frame

`frameDataset(dataset, frameNumber, options)` is exported from
`@dcmjs-org/core`, and from `dcmjs.data` of `@dcmjs-org/dcmjs`. It gives the
view of one frame of an enhanced multi-frame dataset (PS3.3 C.7.6.16).

- **NAT-U-FRAME-1.** `frameNumber` is 1-based, and a numeric string is
  accepted. A missing `frameNumber` is 1. A frame number that is not an
  integer from 1 to `NumberOfFrames` throws a `RangeError`. A frame number
  past the last per-frame item is valid: the view of that frame reads the
  shared item and the root, so a caller can make a new per-frame item.
- **NAT-U-FRAME-2.** `frameDataset` builds a view when `NumberOfFrames` is
  above 1, or when `NumberOfFrames` is 1 or more and the dataset has a
  `SharedFunctionalGroupsSequence` or a `PerFrameFunctionalGroupsSequence`.
  A functional group sequence can be missing or empty. So a caller can use
  the view for a multi-frame image that is not enhanced, for example to
  compute default values for each frame (NAT-U-FRAME-9). Any other dataset
  comes back unchanged (the same object), and the option functions do not
  run.
- **NAT-U-FRAME-3.** The view reads an attribute from the per-frame
  functional group item of the frame first, then from the shared functional
  group item, then from the root. Each standard sequence (functional group
  macro) in a functional group item gives the attributes of its first item.
- **NAT-U-FRAME-4.** A macro item that holds a `SOPInstanceUID` is reference
  or previous value data. The view does not read it.
- **NAT-U-FRAME-5.** A private block or a private hex-tag key directly in a
  functional group item is not a frame attribute. The view does not read
  it; read it from the functional group item. With
  `options.privateMacros: true`, each private sequence there (a private
  macro: an element whose VR is `SQ` by metadata or value shape) is a macro, and gives
  the attributes of its first item, as in NAT-U-FRAME-3. A private block inside a standard macro item is a frame
  attribute: it replaces a root block with the same key, and the hex aliases
  of the view read the block of the frame (NAT-U-HIST-9).
- **NAT-U-FRAME-6.** The view keeps the naturalized form: a one-item
  sequence keeps `[0]`, `length` and the iterator (NAT-U-SQ-1), and the
  private aliases work on the view (NAT-U-HIST-9).
- **NAT-U-FRAME-7.** The view does not change the enumerable keys or the
  values of `dataset`. It adds one non-enumerable key, `_frameDatasets`, the
  cache of the views. A second call with the same arguments gives the same
  view. A change to a root attribute shows in the view. A change to a
  functional group item does not show in a cached view: `delete
  dataset._frameDatasets` to rebuild the views.
- **NAT-U-FRAME-8.** `denaturalizeDataset(view)` writes the functional
  group attributes of the frame and the computed
  attributes of NAT-U-FRAME-9, with their VRs. They do not write the
  inherited root attributes.
- **NAT-U-FRAME-9.** `options.frameAttributes(view, { dataset, frameNumber })`
  returns an object of computed attributes, for example an
  `ImagePositionPatient` that a modality gives in another place. Each one
  becomes an enumerable attribute of the view, and replaces the value of
  NAT-U-FRAME-3. `options.frameProperties(view, { dataset, frameNumber })`
  returns an object of runtime properties, for example `frameNumber` or
  `imageId`. Each one becomes a non-enumerable property of the view. Each
  function gets the view after the functional groups merge, and runs once
  for each cached view. The cache holds a separate view for each set of
  options, so a caller must pass the same function objects on each call
  to use the cache.

### NAT-U-PROD — the two producers

- **NAT-U-PROD-1.** `naturalizeDataset` and `NaturalizedListener` give equal
  objects (equal enumerable content, and the same historical names) for the
  same source, except for the open items in
  [Known differences](#known-differences).

## § Implementation requirements

### NAT-I-CODE — where the behaviour lives

- **NAT-I-CODE-1.** `packages/core/src/utilities/privateBlocks.js` holds the
  private-block rules. Both producers and `denaturalizeDataset` call it. A
  producer does not keep a local copy of these rules.
  - `isPrivateTag(tag)`: `Tag.isPrivateCreator()` or `Tag.isPrivateValue()`.
  - `registeredTagEntry(tag)`: the `registerTag()` entry of a hex tag.
  - `recordVr(vrMap, key, entry, vr)` in `vrMap.js`: the `_vrMap` rule
    (NAT-I-VR-1), for both producers.
  - `toPersonNameValue` and `definePersonNameAccessor` in
    `personNameValue.js`: the PN form and setter (NAT-U-VAL-5). Both
    producers define the setter for each PN attribute of a dataset or item;
    a PN element in a private block converts through its alias when
    `_vrMap` gives PN for it.
  - `valueLength(entry)` in `isMultiVM.js`: the value count of an entry
    (1 for a scalar VM, else a list), for both producers and the set
    utilities.
  - `sequenceValue`, `binaryValue` and `simpleValue` in `naturalValues.js`:
    the sequence, binary and simple value rules, for both producers and
    `setAttribute`. The listener keeps its own scalar rule only for the
    cardinality-violation policy.
  - `ValueRepresentation.read` gives no value for a zero-length string
    element, not one empty value (`[""]`). So every Part 10 reader gives
    `Value: []`, the event stream sends no `value()` call, and both
    producers give `null` or `[]` (NAT-U-VAL-1, NAT-U-VAL-2). An empty value
    in a longer list (`\ab\\c` gives `["", "ab", "", "c"]`) stays.
  - Both producers look up a tag with the `dictionary` proxy, which gives
    `registerTag()` entries and the repeating groups (50xx, 60xx).
  - `setVr`, `setAttribute` and `setPersonName` in
    `naturalizedAttributes.js` (NAT-U-SET).
  - `placePrivateElements(target, vrMap, elements)`: places the private
    elements of one level, then calls `definePrivateAliases`.
  - `definePrivateAliases(target)`: derives every alias from the blocks.
  - `expandPrivateBlocks(dataset)`: gives a shallow view with blocks
    expanded to a creator plus hex-tag elements, and a flat `_vrMap`.
  - `privateBlockKey(group, creator)`: the block key, with the line-break
    escape of NAT-U-PRIV-1. Every producer builds the key with it, and
    `parsePrivateBlockKey` undoes the escape.
  - the overlay rules in `overlaySequence.js` (NAT-I-OVL).
  - `findPrivateBlock` and `reservePrivateBlock` in `privateBlockDict.js`
    (NAT-U-PRIV-11). They use `creatorText` and `firstFreeBlock` of
    `privateBlocks.js`. `DicomDict#privateBlock(groupOrKey, creator,
    { create })` in `packages/legacy` calls them.
- **NAT-I-CODE-2.** `fromNaturalized` denaturalizes the dataset (and
  `_meta`) and streams the result through `fromDataSet`. It does not walk
  the naturalized form itself.

### NAT-I-PLACE — placement of private elements

- **NAT-I-PLACE-1.** A producer collects the private elements of one level
  (dataset, item, file meta) with their naturalized values, and places them
  when the level ends. `NaturalizedListener` keeps them in the object
  frame (`privates`) until `endItem`, `endDataSet` or
  `endFileMetaInformation`.
- **NAT-I-PLACE-2.** The creators of a level are found first, so the order
  of the source does not matter (NAT-U-PRIV-7).
- **NAT-I-PLACE-3.** A creator with an empty value is not a creator. Its
  element keeps its hex tag. A creator value that holds bytes (UN, or an
  `{ InlineBinary }` with base64 or bytes) decodes with the latin1 decoder of
  core, from the first 64 bytes only (the LO maximum), so a malformed large
  value cannot stop the naturalizer. Denaturalize writes the creator as LO.
- **NAT-I-PLACE-4.** The blocks come after the standard attributes in key
  order.
- **NAT-I-PLACE-5.** Each producer shapes values with its own rules before
  placement (NAT-U-VAL), and placement does not change a value.

### NAT-I-BIN — binary fragments

- **NAT-I-BIN-1.** `naturalBinaryFragment(fragment, binaryAs)` in
  `packages/core/src/utilities/binaryFragment.js` converts each fragment for
  both producers. In the default mode, a view that covers its whole buffer
  gives that buffer with no copy. Any other view, and a `SharedArrayBuffer`,
  is copied to a new `ArrayBuffer`.
- **NAT-I-BIN-2.** `checkBinaryAs` rejects a `binaryAs` value other than
  `"ArrayBuffer"` or `"Uint8Array"` with a `TypeError`.
- **NAT-I-BIN-3.** For NAT-U-BIN-6, `isUnSequenceValue` and
  `isItemDictLike` in `packages/core/src/utilities/unSequence.js` are the
  one copy of the read check and the write check. The read check also needs
  a first item length that is undefined or fits in the value. The sequence
  items are Implicit VR Little Endian, also in a Big Endian body.
- **NAT-I-BIN-4.** For NAT-U-BIN-7, `swapBytes` and `swappedCopy` in
  `packages/core/src/utilities/byteSwap.js` are the one byte swap. The word
  width of each VR comes from `BinaryRepresentation.wordWidth`. The readers
  swap once, on a copy, and the writers swap a copy, so the value of the
  caller does not change. The async reader swaps whole words, also on the
  `expectsRaw` path (`readRawBinary`), and swaps the whole pixel value before
  it cuts the frames when a word spans two frames. A VR code that
  `WORD_WIDTHS` does not hold, also a code that `registerVr` adds, has a
  `wordWidth` of 1.

### NAT-I-ALIAS — aliases

- **NAT-I-ALIAS-1.** An alias is an accessor property from
  `Object.defineProperty` with `enumerable: false` and
  `configurable: true`. A dataset alias reads `dataset[blockKey]` when it is
  used. An element alias has a getter and a setter. A creator alias has a
  getter only, so a write throws `TypeError` in strict-mode code.
- **NAT-I-ALIAS-2.** An alias never replaces an own property that is
  already there.
- **NAT-I-ALIAS-3.** The private dictionary lookup uses the `dictionary`
  proxy key `(gggg,"creator",ee)`, so it works only when
  `registerPrivatesModule()` registered the private dictionary.
- **NAT-I-ALIAS-4.** `definePrivateAliases` records each dataset alias, with
  its getter, in a non-enumerable `Symbol.for("dcmjs.privateAliases")` map,
  and it never defines a recorded name again. Each dataset object holds its
  own map: an `Object.create` child does not read or change the map of its
  prototype. An alias is deleted when the
  own property is gone, or when its getter is no longer the recorded one (a
  plain value replaced it). `expandPrivateBlocks` leaves out the block of a
  deleted creator alias and the element of a deleted element alias, with
  no check of the value. A left-out element does not hold its number in
  the block. `fromNaturalized` denaturalizes the dataset itself, not a copy,
  so the record applies.

### NAT-I-VR — the `_vrMap` rules

- **NAT-I-VR-1.** Both producers record `_vrMap[key] = vr` for a standard
  element when the dictionary VR is `ox` or differs from the element VR, and
  for an element with no dictionary entry. `NaturalizedListener` skips an
  event with no VR.
- **NAT-I-VR-2.** `expandPrivateBlocks` copies the flat `_vrMap` entries,
  adds `LO` for each creator, and adds the VR of each block element under
  its new hex tag.

### NAT-I-FRAME — the view of one frame

- **NAT-I-FRAME-1.** `packages/core/src/utilities/frameDataset.js` holds the
  code. The view is `Object.create(dataset)`. The attributes of the shared
  macro items, then of the per-frame macro items, then of `frameAttributes`
  are own properties of the view, defined with `Object.defineProperty`, so an
  inherited alias or PN setter does not run.
- **NAT-I-FRAME-2.** The view has an own `_vrMap`: a copy of the root
  `_vrMap` with the `_vrMap` entries of each macro item that it reads.
- **NAT-I-FRAME-3.** `definePrivateAliases(view)` runs last, so the view
  gets its own alias record (NAT-I-ALIAS-4) for the blocks that it holds.
- **NAT-I-FRAME-4.** `_frameDatasets` is a `Map` from `frameAttributes` to a
  `Map` from `frameProperties` to a `Map` from `privateMacros` to an array
  of views by frame number. The property is non-enumerable and
  configurable.

### NAT-I-NULL — null entries (NAT-U-RT-7)

- **NAT-I-NULL-1.** The rule is in the writer layer, so every write path
  follows it: `BufferStream.writeUTF8String` and `writeAsciiString` write
  `null` as empty text, `dicomJson.pnObjectToString` writes a `null` name as
  an empty name in its position, and `ValueRepresentation.warnNullEntries`
  logs the warning for each `null` entry of a list of a binary VR
  (`isBinary()`: the binary number VRs and AT), whose writer encodes it as
  0. The base `writeBytes` calls it, and the UV writer calls it before it
  turns `null` into `0n`. `denaturalizeValue` keeps `null` entries.
- **NAT-I-NULL-2.** `Tag.write` changes an absent, `null` or `""` value, and
  a list of only `undefined` entries, to `[]`. It changes another
  `undefined` entry to `null`. Both changes occur before the VR writer runs. Thus
  each VR writer gets a list. `SequenceOfItems.writeBytes` writes a `null`
  item as an empty item. `test/core/absentValues.test.js` checks each form
  for each VR, in explicit and implicit VR little endian.

### NAT-I-OVL — overlay groups (NAT-U-OVL)

- **NAT-I-OVL-1.** `packages/core/src/utilities/overlaySequence.js` holds the
  overlay rules. Both producers, `denaturalizeDataset`, `deepCloneInstance`
  and the set utilities call it:
  - `overlayItem(overlays, tag)`: the item of the group of `tag` in a map
    from group to item, made on first use, or `undefined` for a tag that is
    not in an overlay group.
  - `placeOverlayItems(target, overlays)`: sets `group` on each item, sets
    `OverlaySequence` with `sequenceValue`, and calls
    `defineOverlayAliases`.
  - `defineOverlayAliases(target)`: one alias for each element of each
    item. The keyword maps to its element number through the `6000` range
    entries of `dictionary.ranges.data.js`.
  - `copyOverlayAliases(source, copy)`: for `deepCloneInstance`.
  - `overlayElementTarget(dataset, tag, create)`: the item and keyword of an
    overlay hex tag, for the set utilities.
  - `denaturalizeOverlays(dataset, target, denaturalize)`: writes the hex
    keys, then the items.
- **NAT-I-OVL-2.** An alias follows NAT-I-ALIAS-1 and NAT-I-ALIAS-2. Its
  getter finds the item of its group in `this.OverlaySequence` when it is
  used. `defineOverlayAliases` records each alias with its getter in a
  non-enumerable `Symbol.for("dcmjs.overlayAliases")` map, as in
  NAT-I-ALIAS-4. An alias is deleted when its own property is gone, or when
  its getter is no longer the recorded one. A write through an alias
  inherited by an `Object.create` child changes the item of the parent.
- **NAT-I-OVL-3.** `naturalizeDataset` writes an overlay element into its
  item in place of the dataset, with the same element rules.
  `NaturalizedListener` keeps the items of each object frame in
  `overlays`. `endObject` calls `placeOverlayItems` before
  `placePrivateElements`, so `OverlaySequence` comes before the blocks in
  key order (NAT-I-PLACE-4).
- **NAT-I-OVL-4.** `denaturalizeDataset` skips `OverlaySequence` and each
  overlay hex key in its main loop, and calls `denaturalizeOverlays` with
  the source dataset after the loop. The view of `expandPrivateBlocks` has
  no alias record, so the call does not use the view. Each item
  denaturalizes with the same `nameMap`. The `nameMap` gives group `6000`
  for an overlay keyword, and `denaturalizeOverlays` puts the group of the
  item in its place. A deleted alias leaves its item element out. A hex key
  is a value that the user set, so it is written also after a delete.
- **NAT-I-OVL-5.** `lookupTagRangeHex` gives no entry for an odd group, so
  the dictionary proxy gives no curve or overlay keyword to a private group
  (NAT-U-OVL-7).

### NAT-I-RT — block number assignment

- **NAT-I-RT-1.** The used block numbers of a group are the `xx` of each
  flat private creator and of each flat private element in that group that
  does not join a block (NAT-U-RT-1). A flat key is an 8-digit hex key, or a
  `registerTag()` keyword of a private tag.
- **NAT-I-RT-2.** The first pass gives each block its `reservedBlock` when
  that number is free. The second pass gives the remaining blocks the first
  free number. So a block that must move never takes the number of a block
  that can stay.

## Known differences

These are open items against NAT-U-PROD-1. They are older than the private
block form, and they apply to standard attributes too.

- **Fragment grouping.** For encapsulated pixel data, the number of entries
  in the binary list depends on the source. `fromPart10` gives the raw
  fragments when the file has no Basic Offset Table, and
  `DicomMessage.readFile` gives frames.
- **DICOM JSON `InlineBinary`.** `naturalizeDataset` keeps
  `{ InlineBinary: base64 }` (NAT-U-BIN-4). `fromDicomWebJson` into
  `NaturalizedListener` decodes the base64 to a list of one fragment.
- **Precision retention.** `NaturalizedListener` keeps the source string of
  an IS or DS value that a JavaScript number cannot reproduce.
  `naturalizeDataset` keeps the value as the dict holds it.
- **Cardinality violations.** `NaturalizedListener` applies its
  `cardinalityViolationPolicy` to a scalar-VM attribute with more than one
  value. `naturalizeDataset` keeps the list and does not warn.

## Tests

| Requirement | Test |
| --- | --- |
| NAT-U-PRIV, NAT-U-HIST-1/2/7/8, NAT-U-PROD-1 | `test/core/privateBlocks.test.js` |
| NAT-U-PRIV-9/10, NAT-U-RT-1 (flat elements) | `test/core/privateBlocks.test.js` |
| NAT-U-PRIV-11 | `test/privateBlock.test.js` (the same file on `master`), `test/core/privateBlocks.test.js` |
| NAT-U-RT-3, NAT-U-RT-4 | `test/core/privateBlocks.test.js` |
| NAT-U-RT-2 (writer path) | `test/core/privateBlocks.test.js` |
| NAT-U-HIST-3, NAT-U-RT-2 | `test/issues/issue388-private-tags.test.js` |
| NAT-U-HIST-4, NAT-U-PRIV-5 | `test/eventStream/NaturalizedListener.test.js` |
| NAT-U-BIN-1/2/3, NAT-U-PROD-1 (binary) | `test/core/binaryValues.test.js` |
| NAT-U-BIN-6 | `test/sync-async-parser-equivalency.test.js` |
| NAT-U-BIN-7 | `test/big-endian.test.js` |
| NAT-U-VAL-5 (PN setter), NAT-U-SET | `test/core/naturalizedAttributes.test.js` |
| NAT-U-OVL, NAT-U-PROD-1 (overlays) | `test/core/overlaySequence.test.js` |
| NAT-U-VAL-7 | `test/single-value-text-vrs.test.js`, `test/issues/issue46-lt-single-valued.test.js` |
| NAT-U-VAL, NAT-U-SQ | `test/core/naturalizeDataset.test.js`, `test/issues/issue218-single-item-sq.test.js` |
| NAT-U-HIST-9, NAT-I-ALIAS-4 (`Object.create` children) | `test/core/privateBlocks.test.js` |
| NAT-U-HIST-6, NAT-U-SQ-1 (`deepCloneInstance`) | `packages/core/test/createInstance.test.js` |
| NAT-U-FRAME | `test/core/frameDataset.test.js` |
| NAT-U-RT-8 | `test/issues/issue531-ds-exponent.test.js` |
