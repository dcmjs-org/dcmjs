/**
 * Issue-derived regression tests — private tags through the naturalizer.
 *
 * #388 (A — synthetic): https://github.com/dcmjs-org/dcmjs/issues/388
 *   Upstream symptom (0.19.x): a SQ item containing private tags
 *   naturalized to numeric-string keys ("20051404"); the old
 *   addAccessors defined those keys ON the sequence array, so the array
 *   was extended to millions of undefined entries and denaturalization
 *   crashed with a TypeError.
 *   1.0 status: addAccessors uses a Proxy — the numeric-string keys stay
 *   on the ITEM, the sequence keeps length 1, and no TypeError occurs.
 *   denaturalizeDataset used to silently DROP the private elements
 *   (numeric-string keys are not in nameMap); naturalizeDataset now
 *   records their VR in _vrMap and denaturalizeDataset rebuilds a
 *   writable element from it, so the write → re-read round trip keeps
 *   them — pinned green below (review finding 4 in the PR #512 map).
 *
 * #215 (A — synthetic): https://github.com/dcmjs-org/dcmjs/issues/215
 *   Upstream ask: custom/private tags should survive
 *   naturalize → denaturalize via a custom dictionary.
 *   1.0 status:
 *   - The supported path is the DicomMetaDictionary INSTANCE constructor:
 *     new DicomMetaDictionary(customDictionary).denaturalizeDataset(ds)
 *     keeps elements whose naturalized key matches a custom entry's
 *     `name` (pinned green below).
 *   - The static path keeps unregistered private tags via the VR that
 *     naturalizeDataset records in _vrMap (pinned green below), and
 *     registerTag()-registered names denaturalize symmetrically via the
 *     registry's own name index (packages/core/src/dictionary.fast.js
 *     lookupRegisteredTagByName), which never mutates the shared
 *     DicomMetaDictionary.nameMap — pinned green below (review finding
 *     32 in the PR #512 map).
 *
 * How private VRs resolve on read: src/index.js registers
 * dictionary.private.data.js via registerPrivatesModule(); explicit-VR
 * streams carry the VR anyway, so LO private elements read back as LO.
 */
import dcmjs from "../../src/index.js";
import { createSampleDicom } from "../helper/sampleDicomPart10.js";

const { DicomMessage, DicomMetaDictionary } = dcmjs.data;

const CREATOR = "ACME_PRIVATE_1.0";

function makeBuffer() {
    return createSampleDicom({
        dict: {
            // top-level private block (#215)
            "00090010": { vr: "LO", Value: [CREATOR] },
            "00091001": { vr: "LO", Value: ["private-top"] },
            // SQ whose single item mixes a standard tag with privates (#388)
            "00081115": {
                vr: "SQ",
                Value: [
                    {
                        "0020000E": { vr: "UI", Value: ["1.2.3.4"] },
                        "00090010": { vr: "LO", Value: [CREATOR] },
                        "00091001": { vr: "LO", Value: ["private-in-sq"] }
                    }
                ]
            }
        }
    });
}

describe("issue #388 — SQ items with private tags naturalize without accessor collision", () => {
    it("private elements land in a block on the item; the sequence length stays 1", () => {
        const dataset = DicomMetaDictionary.naturalizeDataset(
            DicomMessage.readFile(makeBuffer()).dict
        );
        const seq = dataset.ReferencedSeriesSequence;

        // The 0.19.x failure mode was seq.length exploding to 20051404+
        expect(seq.length).toBe(1);

        const item = seq[0];
        // the private block is one key; the hex tags are hidden aliases
        expect(Object.keys(item)).toEqual(
            expect.arrayContaining([`0009:${CREATOR}`, "SeriesInstanceUID"])
        );
        expect(Object.keys(item)).not.toContain("00091001");
        expect(item[`0009:${CREATOR}`].x01).toEqual(["private-in-sq"]);
        expect(item["00090010"]).toBe(CREATOR);
        expect(item["00091001"]).toEqual(["private-in-sq"]);
        expect(item.SeriesInstanceUID).toBe("1.2.3.4");

        // the single-item value is the item, so the keys resolve on it too
        expect(seq["00091001"]).toEqual(["private-in-sq"]);
    });

    it("denaturalizing the mixed item does not throw and keeps the standard element", () => {
        const dataset = DicomMetaDictionary.naturalizeDataset(
            DicomMessage.readFile(makeBuffer()).dict
        );
        // The upstream crash was a TypeError while traversing the
        // artificially extended sequence. 1.0 must not throw.
        const denaturalized = DicomMetaDictionary.denaturalizeDataset(dataset);
        expect(denaturalized["00081115"].Value.length).toBe(1);
        expect(denaturalized["00081115"].Value[0]["0020000E"].Value).toEqual([
            "1.2.3.4"
        ]);
    });

    // Formerly a KNOWN GAP: denaturalizeDataset dropped elements whose
    // naturalized key is a numeric tag string (logged "Unknown name in
    // dataset 00090010/00091001" and omitted them). naturalizeDataset
    // now records the original VR of dictionary-less elements in _vrMap,
    // and denaturalizeDataset rebuilds a writable element from it, so
    // the private creator and value elements survive the round trip.
    it("#388: private elements inside SQ items survive denaturalize → write → re-read", () => {
        const dicomDict = DicomMessage.readFile(makeBuffer());
        const dataset = DicomMetaDictionary.naturalizeDataset(dicomDict.dict);
        dicomDict.dict = DicomMetaDictionary.denaturalizeDataset(dataset);
        const reread = DicomMessage.readFile(dicomDict.write());
        const item = reread.dict["00081115"].Value[0];
        expect(item["00090010"].Value).toEqual([CREATOR]);
        expect(item["00091001"].Value).toEqual(["private-in-sq"]);
    });
});

describe("issue #215 — private/custom tags through naturalize → denaturalize", () => {
    it("top-level private tags naturalize to a block, readable through hex aliases", () => {
        const dataset = DicomMetaDictionary.naturalizeDataset(
            DicomMessage.readFile(makeBuffer()).dict
        );
        expect(dataset["00090010"]).toBe(CREATOR);
        expect(dataset["00091001"]).toEqual(["private-top"]);
    });

    it("instance denaturalizeDataset with a custom dictionary preserves the private element", () => {
        // The supported custom-dictionary path: entries whose `name`
        // matches the naturalized key map back to their tag.
        const customDictionary = {
            "(0009,0010)": {
                tag: "(0009,0010)",
                vr: "LO",
                name: "00090010",
                vm: "1",
                version: "Custom"
            },
            "(0009,1001)": {
                tag: "(0009,1001)",
                vr: "LO",
                name: "00091001",
                vm: "1",
                version: "Custom"
            }
        };
        const instance = new DicomMetaDictionary(customDictionary);
        const dataset = DicomMetaDictionary.naturalizeDataset(
            DicomMessage.readFile(makeBuffer()).dict
        );
        const denaturalized = instance.denaturalizeDataset(dataset);
        expect(denaturalized["00090010"].vr).toBe("LO");
        expect(denaturalized["00090010"].Value).toEqual([CREATOR]);
        expect(denaturalized["00091001"].vr).toBe("LO");
        expect(denaturalized["00091001"].Value).toEqual(["private-top"]);
    });

    // Formerly a KNOWN GAP: static denaturalizeDataset warned "Unknown
    // name in dataset" and omitted UNREGISTERED private elements
    // entirely. They now keep the VR recorded by naturalizeDataset in
    // _vrMap, and the rebuilt elements are writable.
    it("#215: unregistered top-level private tags survive static denaturalize and write", () => {
        const dicomDict = DicomMessage.readFile(makeBuffer());
        const dataset = DicomMetaDictionary.naturalizeDataset(dicomDict.dict);
        const denaturalized = DicomMetaDictionary.denaturalizeDataset(dataset);
        expect(denaturalized["00090010"].vr).toBe("LO");
        expect(denaturalized["00090010"].Value).toEqual([CREATOR]);
        expect(denaturalized["00091001"].vr).toBe("LO");
        expect(denaturalized["00091001"].Value).toEqual(["private-top"]);

        // the rebuilt elements must be writable, not UN-with-strings
        dicomDict.dict = denaturalized;
        const reread = DicomMessage.readFile(dicomDict.write());
        expect(reread.dict["00091001"].Value).toEqual(["private-top"]);
    });

    it("#215: a hex key with no recorded VR writes UN by default", () => {
        const dataset = {
            "00291010": ["ACME"],
            PatientID: "123456"
        };
        const denaturalized = DicomMetaDictionary.denaturalizeDataset(dataset);
        expect(denaturalized["00100020"].Value).toEqual(["123456"]);

        const dicomDict = DicomMessage.readFile(makeBuffer());
        dicomDict.dict = denaturalized;
        const entry = DicomMessage.readFile(dicomDict.write()).dict["00291010"];
        expect(entry.vr).toBe("UN");
        expect(new TextDecoder().decode(entry.Value[0])).toBe("ACME");
        expect(() =>
            DicomMetaDictionary.denaturalizeDataset(dataset, undefined, {
                ignoreErrors: false
            })
        ).toThrow(/00291010.*_vrMap/);
    });

    // Formerly a KNOWN GAP: registerTag("00091001", { name:
    // "AcmePrivateValue", ... }) made naturalizeDataset emit the custom
    // keyword, but DicomMetaDictionary.nameMap never learned it, so
    // static denaturalizeDataset dropped the renamed element again.
    // registerTag() now also indexes the entry by name in its own
    // registry, which denaturalizeDataset consults on a nameMap miss —
    // symmetric registration (review finding 32 in the PR #512 map).
    it("#215: registerTag() names round-trip symmetrically through denaturalize", () => {
        const { registerTag } = require("../../src/dictionary.fast.js");
        registerTag("00091001", {
            name: "AcmePrivateValue",
            vr: "LO",
            vm: "1"
        });
        const dataset = DicomMetaDictionary.naturalizeDataset(
            DicomMessage.readFile(makeBuffer()).dict
        );
        expect(dataset.AcmePrivateValue).toBe("private-top");
        const denaturalized = DicomMetaDictionary.denaturalizeDataset(dataset);
        expect(denaturalized["00091001"]).toBeDefined();
        expect(denaturalized["00091001"].vr).toBe("LO");
        expect(denaturalized["00091001"].Value).toEqual(["private-top"]);
    });

    // Guard against the PR #512 approach to the same symmetry: there the
    // naturalizer wrote registered entries into the shared
    // DicomMetaDictionary.nameMap as a side effect of READING a dataset,
    // so one dataset's custom entries leaked into every later
    // naturalize/denaturalize in the process (review finding 32). The
    // symmetry must come from the registerTag registry, never from
    // mutating the global name map.
    it("#215: naturalize/denaturalize never write registered names into the shared nameMap", () => {
        const { registerTag } = require("../../src/dictionary.fast.js");
        registerTag("00091001", {
            name: "AcmePrivateValue",
            vr: "LO",
            vm: "1"
        });
        const before = Object.keys(DicomMetaDictionary.nameMap).length;
        const dataset = DicomMetaDictionary.naturalizeDataset(
            DicomMessage.readFile(makeBuffer()).dict
        );
        DicomMetaDictionary.denaturalizeDataset(dataset);
        expect(DicomMetaDictionary.nameMap.AcmePrivateValue).toBeUndefined();
        expect(Object.keys(DicomMetaDictionary.nameMap).length).toBe(before);
    });
});
