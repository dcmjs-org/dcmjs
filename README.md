<div align="center">
  <h1>dcmjs</h1>
  <p>JavaScript implementation of DICOM manipulation. This code is an outgrowth of several efforts to implement web applications for medical imaging.  the package should also work fine on node.</p>
</div>

<hr />

[![CI](https://github.com/dcmjs-org/dcmjs/actions/workflows/publish-package.yml/badge.svg)](https://github.com/dcmjs-org/dcmjs/actions?query=workflow:publish-package)

**Note: this code is a work-in-progress**

This is a community effort so please help improve support for a wide range of DICOM data and use cases.

See [live examples here](https://dcmjs2.netlify.app/)

# Goals

_Overall the code should:_

- Support reading and writing of correct DICOM objects in JavaScript for browser or node environments
- Provide a programmer-friendly JavaScript environment for using and manipulating DICOM objects
- Include a set of useful demos to encourage correct usage of dcmjs and modern DICOM objects
- Encourage correct referencing of instances and composite context when creating derived objects
- Current target is modern web browsers, but a set of node-based utilities also makes sense someday

_Architectural goals include:_

- Use modern JavaScript programming methods (currently ES6) but avoid heavy frameworks
- Leverage modern DICOM standards but avoid legacy parts
- Support straightforward integration with multiple JavaScript deployment targets (browser, node, etc) and frameworks.

_Parts of DICOM that dcmjs *will* focus on:_

- Enhanced Multiframe Images
- Segmentation Objects
- Parametric Maps
- Structured Reports

_Parts of DICOM that dcmjs *will not* focus on:_

- DIMSE (legacy networking like C-STORE, C-FIND, C-MOVE, etc). See the [dcmjs-dimse](https://github.com/PantelisGeorgiadis/dcmjs-dimse) project for that.
- Physical Media (optical disks). See [this FAQ](https://www.dclunie.com/medical-image-faq/html/index.html) if you need to work with those.
- Image rendering. See [dcmjs-imaging](https://github.com/PantelisGeorgiadis/dcmjs-imaging) for this.
- Encapsulated transfer syntax transcoding. See [dcmjs-codecs](https://github.com/PantelisGeorgiadis/dcmjs-codecs) for this.
- 3D rendering.  See [vtk.js](https://kitware.github.io/vtk-js/index.html).
- Radiology review application - see [OHIF](https://ohif.org).
- Deidentification and data organization - see [dcm-organize](https://github.com/bebbi/dcm-organize) for this.

# Usage

## In Browser

```html
<script type="text/javascript" src="https://unpkg.com/dcmjs"></script>
```

## In Node

Add **dcmjs** to your application (pnpm):

```bash
pnpm add dcmjs       # dcmjs 1.x, the same code as @dcmjs-org/dcmjs
pnpm add dcmjs@0.x   # the 0.x maintenance line (branch 0.x, fixes only)
```

The same versions can be installed with `npm install` or Yarn in **your** project; those clients are fine for consuming the published package. **Building this repository** is pnpm-only (see below).

## dcmjs 1.0 (`@dcmjs-org/dcmjs`)

dcmjs 1.0 publishes as `@dcmjs-org/dcmjs`. From 1.1.0, the unscoped `dcmjs` package publishes the same versions: each of its entries re-exports the same entry of `@dcmjs-org/dcmjs`, so an application that uses both names gets one copy of the code when one version of `@dcmjs-org/dcmjs` satisfies both. `https://unpkg.com/dcmjs` serves the 1.x UMD build. The 0.x line moves to the npm dist-tag `release-0.x`; install it with the version range `dcmjs@0.x`.

```bash
npm install @dcmjs-org/dcmjs
```

Its default export has exactly the 0.52 names. The new engines are subpath imports, so the default bundle does not contain them:

```js
import dcmjs from "@dcmjs-org/dcmjs"; // the 0.52 surface
import { DicomEventStream } from "@dcmjs-org/dcmjs/eventStream";
import { writeDicomDir } from "@dcmjs-org/dcmjs/media";
import { encapsulatePdf } from "@dcmjs-org/dcmjs/encapsulated";
import { buildImageDataset } from "@dcmjs-org/dcmjs/image";
```

**FHIR is preliminary.** The DICOM-to-FHIR mapping is the separate package `@dcmjs-org/fhir`. The wrapper does not re-export it as a subpath; install and import `@dcmjs-org/fhir` directly to use it. Its options and output can change in a minor release (see [packages/fhir/README.md](packages/fhir/README.md)). `DicomEventStream` has no FHIR methods: give the result of `toNaturalized()` to `toFhir()` of `@dcmjs-org/fhir`.

The subpaths are ES modules only: a `require()` of a subpath fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`. `build/dcmjs.js` (UMD, for a script tag, or for `require("@dcmjs-org/dcmjs")`) has the default export only. Use `import` for the default entry too when you use a subpath: a `require()` of the default entry loads the UMD build, which is a second copy of the reader state (the log level, `registerTag()` entries). jest resolves with the CommonJS conditions, so a jest config maps the default entry to `build/dcmjs.es.js` and each subpath to its `build/<name>.es.js` file with `moduleNameMapper`; [docs/MIGRATION.md](docs/MIGRATION.md) gives the config.

## Write a DICOM image

`buildImageDataset` takes already-decoded pixels and returns a naturalized
dataset that uses DICOM keywords such as `Rows` and `SOPClassUID`. This Node.js
example saves a 2 × 2 grayscale Secondary Capture image as a DICOM Part 10 file.

```js
import { writeFileSync } from "node:fs";
import dcmjs from "@dcmjs-org/dcmjs";
import { buildImageDataset } from "@dcmjs-org/dcmjs/image";

const dataset = buildImageDataset({
    pixels: new Uint8Array([0, 85, 170, 255]),
    rows: 2,
    columns: 2,
    samplesPerPixel: 1,
    photometricInterpretation: "MONOCHROME2",
    bitsStored: 8,
    pixelRepresentation: 0
});

const bytes = dcmjs.data.datasetToBuffer(dataset);
writeFileSync("example.dcm", bytes);
```

The builder supplies the Secondary Capture SOP Class UID and generates UIDs for
the study, series, and image instance. Rows, columns, and samples per pixel
must agree with the number of samples. The typed array determines
`BitsAllocated`, and the builder sets `HighBit` to `BitsStored` minus one.
This example stores unsigned 8-bit samples, so `PixelRepresentation` is 0.
The [imaging package guide](packages/imaging/README.md) covers frame counts
and other image dataset options.

`datasetToBuffer` writes a Part 10 byte buffer using the dataset and its
`_meta` file metadata, which `buildImageDataset` supplies. To convert
keyword-based attributes into a tag-keyed dictionary, use
`DicomMetaDictionary.denaturalizeDataset`. For example, it converts
`{ Rows: 2 }` to `{ "00280010": { vr: "US", Value: ["2"] } }`.
`DicomMessage.readFile` returns the same tag-keyed structure in `.dict` and
decodes binary numeric fields such as `Rows` into numbers. Call
`DicomMetaDictionary.naturalizeDataset` on `.dict` to get keyword access again.
See the [naturalized dataset specification](docs/specs/naturalized-dataset.md)
for details.

## For Developers

Building and testing this repository requires **[pnpm](https://pnpm.io/)** and **Node.js 22.13 or newer** (pnpm 12 and this repo’s tooling expect that baseline; Rollup’s dependency chain expects a modern `crypto` global). CI runs tests on Node 22 and 24, and runs the production Rollup build on Node 24. The test job also builds `build/dcmjs.js` and the ESM entries (`build/*.es.js`), because `test/bundle-size.test.js` measures them; that suite rebuilds them whenever `build/` is absent or older than its sources. The pnpm version is pinned under `packageManager` in `package.json`. Enable [Corepack](https://nodejs.org/api/corepack.html) (`corepack enable`) and use pnpm for every install and script:

```bash
corepack enable
git clone https://github.com/dcmjs-org/dcmjs
cd dcmjs
pnpm install
pnpm run build
pnpm test
```

Other common tasks:

```bash
pnpm run build:examples   # Rollup build + copy bundles into examples/js
pnpm run lint             # ESLint (writes fixes)
pnpm run format           # Prettier (writes)
pnpm run format:check     # Prettier (check only)
```

**Yarn is no longer supported** for working in this repo: there is no `yarn.lock`, and installs, builds, and CI are aligned with `pnpm-lock.yaml` only. Use pnpm so dependency resolution matches lockfile and automation.

After changing dependencies in `package.json`, refresh the lockfile with `pnpm run install:update-lockfile` (or `pnpm install --no-frozen-lockfile`) before opening a PR.

## For Maintainers and Contributors

Publish new version automatically from commit:

Use the following "Commit Message Format" when drafting commit messages. If you're merging a 3rd party's PR, you have the ability to override the supplied commit messages by doing a "Squash & Merge":

- [Commit Message Format](https://semantic-release.gitbook.io/semantic-release/#commit-message-format)

Note: Be wary of `BREAKING_CHANGE` in commit message descriptions, as this can force a major version bump.

Be sure to use lower case for the first letter of your semantic commit message, so use `fix` not `Fix` or `feat` not `Feat`, have a space after the : and make the PR github review title follow the SAME rules.  It is the PR review title that determins the final commit message and will be used for semantic detection.

Note: a new package version will be published only if the commit comes from a PR.

### Optional Tooling

It is advised to use the git-cz, i.e.:

- install git-cz

```bash
pnpm add -g git-cz
# or: npm install -g git-cz
```

- how to commit

```
git-cz --non-interactive --type=fix --subject="commit message"
```

More info at [git-cz](https://www.npmjs.com/package/git-cz).

## DICOM Dictionary

The dcmjs library includes DICOM data dictionaries that map DICOM tags to their metadata (VR, VM, etc.). To optimize load performance, the library uses a pre-compiled "fast dictionary" format.

### Dictionary Files

- **`src/dictionary.fast.js`** - Pre-compiled fast dictionary (used at runtime)
- **`generate/dictionary.mjs`** - Source dictionary generator
- **`src/privateDictionary.js`** - Private tag definitions

### Updating the Dictionary

When DICOM standards are updated or new tags need to be added:

1. **Generate the dictionary from DICOM standards** (downloads latest PS3.6 and PS3.7 XML from dicom.nema.org):
   ```bash
   pnpm run generate-dictionary
   ```
   This creates/updates `generate/dictionary.js` with the latest tag definitions.

2. **Pack the dictionary into optimized format**:
   ```bash
   pnpm run pack-dictionary
   ```
   This generates the optimized `src/dictionary.fast.js` used at runtime.

### Why the Fast Dictionary?

The fast dictionary was introduced to significantly improve library load performance. The original dictionary format required complex runtime processing during module initialization, which added substantial overhead, especially in applications that frequently import dcmjs.

**Performance Benchmark Results (Bun):**

```
Old dictionary (generate/dictionary.mjs): 181.16 ms
New dictionary (src/dictionary.fast.js):    19.04 ms
Performance improvement: 9.52x faster

ESM main (dcmjs.es.js):         112.01 ms
ESM private (loadPrivateTags):    0.01 ms
ESM total:                      112.01 ms

UMD (dcmjs.js):                  72.11 ms
```

The fast dictionary reduces initial load time by over 9x, making it especially beneficial for:
- Server-side applications that spawn multiple workers
- Build tools and bundlers
- Applications with frequent module reloading during development
- Environments where startup time is critical

## Community Participation

Use this repository's issues page to report any bugs. Please follow [SSCCE](http://sscce.org/) guidelines when submitting issues.

Use github pull requests to make contributions.

## Unit Tests

Tests are written using the [Jest](https://jestjs.io) testing framework and live in the `test/` folder. Test file names must end with `.test.js`.

Pull requests should either update existing tests or add new tests in order to ensure good test coverage of the changes being made.

To run all tests use `pnpm test`. To only run specific tests use Jest's [`.only`](https://www.testim.io/blog/unit-testing-best-practices/) feature. If you're using VS Code, an extension such as [`firsttris.vscode-jest-runner`](https://marketplace.visualstudio.com/items?itemName=firsttris.vscode-jest-runner) can be used to step through specific tests in the debugger.

Read all about unit testing best practices [here](https://www.testim.io/blog/unit-testing-best-practices/).

# Status

Currently dcmjs is an early-stage development experiment, but already has valuable functionality.

## Implemented

- Bidirectional conversion to and from part 10 binary DICOM and DICOM standard JSON encoding (as in [DICOMweb](http://dicomweb.org))
- Bidirectional convertion to and from DICOM standard JSON and a programmer-friendly high-level version (high-level form is called the "naturalized" form in the code).

## In development

- Creation of (correct) enhanced multiframe DICOM objects from legacy image objects
- Creation of (correct) derived DICOM objects such as Segmentations and Structured Reports

## TODO

- Create a test suite of input and output DICOM objects
- Test interoperability with other DICOM implementations
- Add documentation

# History

- 2014
  - [DCMTK](dcmtk.org) cross compiled to javascript at [CTK Hackfest](http://www.commontk.org/index.php/CTK-Hackfest-May-2014). While this was useful and powerful, it was heavyweight for typical web usage.
- 2016
  - A [Medical Imaging Web Appliction meeting at Stanford](http://qiicr.org/web/outreach/Medical-Imaging-Web-Apps/) and [follow-on hackfest in Boston](http://qiicr.org/web/outreach/MIWS-hackfest/) helped elaborate the needs for manipulating DICOM in pure Javascript.
  - Based on [DICOM Part 10 read/write code](https://github.com/OHIF/dicom-dimse) initiated by Weiwei Wu of [OHIF](http://ohif.org), Steve Pieper [developed further features](https://github.com/pieper/sites/tree/gh-pages/dcmio) and [examples of creating multiframe and segmentation objects](https://github.com/pieper/sites/tree/gh-pages/DICOMzero) discussed with the community at RSNA
- 2017
  - At [NA-MIC Project Week 25](https://na-mic.org/wiki/Project_Week_25) Erik Ziegler and Steve Pieper [worked](https://na-mic.org/wiki/Project_Week_25/DICOM_Segmentation_Support_for_Cornerstone_and_OHIF_Viewer)
    with the community to define some example use cases to mix the pure JavaScript DICOM code with Cornerstone and [CornerstoneTools](https://github.com/chafey/cornerstoneTools).
- 2018-2022
  - Work continues to develop SR and SEG support to [OHIFViewer](http://ohif.org) allow interoperability with [DICOM4QI](https://legacy.gitbook.com/book/qiicr/dicom4qi/details)
- 2022-present
  - dcmjs is used by a number of projects and as of January 2025 has about 15,000 weekly [downloads from npm]([url](https://www.npmjs.com/package/dcmjs)).

# Support

The developers gratefully acknowledge their research support:

- Open Health Imaging Foundation ([OHIF](http://ohif.org))
- Quantitative Image Informatics for Cancer Research ([QIICR](http://qiicr.org))
- [Radiomics](http://radiomics.io)
- The [Neuroimage Analysis Center](http://nac.spl.harvard.edu)
- The [National Center for Image Guided Therapy](http://ncigt.org)
- The [NCI Imaging Data Commons](https://imagingdatacommons.github.io/) NCI Imaging Data Commons: contract number 19X037Q from Leidos Biomedical Research under Task Order HHSN26100071 from NCI
- dcmjs is being used and partially supported by [dicom-curate](https://github.com/bebbi/dicom-curate)

## Logging

This library uses [loglevel](https://github.com/pimterry/loglevel) for logging. By default, the log level is set to "warn". You can change the log level by setting the `LOG_LEVEL` environment variable or by using the `setLevel` method in your code.
