import { DicomMetaDictionary, frameDataset } from "@dcmjs-org/core";
import { DicomMessage, datasetToBuffer } from "@dcmjs-org/legacy";
import { DicomEventStream } from "../../src/eventStream/api.js";

const denaturalize = (dataset, options) =>
    DicomMetaDictionary.denaturalizeDataset(dataset, undefined, options);

const example = () => ({
    SOPClassUID: "1.2.840.10008.5.1.4.1.1.7",
    SOPInstanceUID: "2.25.1",
    _meta: {},
    20050014: ["Synthetic creator"],
    "2005140F": [{ "2005100E": [1.5] }],
    20051410: { Alphabetic: "Synthetic^Fixture" }
});

it("writes inferred SQ, PN and UN through the ordinary DICOM writer", () => {
    const input = example();
    const original = JSON.stringify(input);
    const dict = denaturalize(input);
    expect(JSON.stringify(input)).toBe(original);
    expect(dict["20050014"].vr).toBe("LO");
    expect(dict["2005140F"].vr).toBe("SQ");
    expect(dict["20051410"].vr).toBe("PN");
    const { dict: read } = DicomMessage.readFile(
        Uint8Array.from(datasetToBuffer(input)).buffer
    );
    expect(read["2005140F"].vr).toBe("SQ");
    expect(read["20051410"].vr).toBe("PN");
    const child = read["2005140F"].Value[0]["2005100E"];
    expect(child.vr).toBe("UN");
    expect([...new Uint8Array(child.Value[0])]).toEqual([
        0x31, 0x2e, 0x35, 0x20
    ]);
});

it("propagates strict errors into sequence items and named private blocks", () => {
    expect(() => datasetToBuffer(example(), { ignoreErrors: false })).toThrow(
        /2005100E.*_vrMap/
    );
    expect(() =>
        denaturalize(
            {
                "0029:Synthetic": {
                    creator: "Synthetic",
                    reservedBlock: 0x10,
                    x01: 3
                }
            },
            { ignoreErrors: false }
        )
    ).toThrow(/00291001.*private block 0029:Synthetic.*_vrMap/);
});

it("applies strict mode to the Part 10 event-stream writer", async () => {
    await expect(
        DicomEventStream.fromNaturalized(example()).toPart10({
            ignoreErrors: false
        })
    ).rejects.toThrow(/2005100E.*_vrMap/);
});

it.each([undefined, { allowInvalidVRLength: true }])(
    "keeps tolerant UN text encoding when the event-stream writer has no strict option",
    async writeOptions => {
        const input = {
            ...example(),
            SpecificCharacterSet: "ISO_IR 100",
            "2005140E": ["☃"]
        };
        const output = await DicomEventStream.fromNaturalized(input).toPart10(
            writeOptions
        );
        const value = DicomMessage.readFile(output).dict["2005140E"];
        expect(value.vr).toBe("UN");
        expect([...new Uint8Array(value.Value[0])]).toEqual([0x3f, 0x20]);
    }
);

it("uses recorded, explicit and dictionary VRs before interpreting value shape", () => {
    const dict = denaturalize(
        {
            _vrMap: { "00291002": "SH" },
            "00291002": { vr: "LO", Value: ["value"] },
            "00291003": { vr: "OB", InlineBinary: "AQI=" },
            "00291004": { vr: "OB", BulkDataURI: "urn:synthetic:binary" },
            "00080060": ["OT"]
        },
        { ignoreErrors: false }
    );
    expect(dict["00291002"]).toEqual({ vr: "SH", Value: ["value"] });
    expect([...new Uint8Array(dict["00291003"].Value[0])]).toEqual([1, 2]);
    expect(dict["00291004"].Value).toEqual([
        { BulkDataURI: "urn:synthetic:binary" }
    ]);
    expect(dict["00080060"].vr).toBe("CS");
});

it("encodes a fallback UN using the parent sequence's specified character set", () => {
    const dict = denaturalize({
        SpecificCharacterSet: "ISO_IR 100",
        "2005140F": [{ "2005100E": ["é", 2] }]
    });
    expect([
        ...new Uint8Array(dict["2005140F"].Value[0]["2005100E"].Value[0])
    ]).toEqual([0xe9, 0x5c, 0x32, 0x20]);
});

it("recognizes nested and flat private macros by shape without merging PN", () => {
    const view = frameDataset(
        {
            NumberOfFrames: 1,
            SharedFunctionalGroupsSequence: [
                {
                    "0029:Synthetic": {
                        x01: { SliceThickness: 2 },
                        x02: { Alphabetic: "Fixture" }
                    },
                    "2005140F": [{ EchoTime: 3 }]
                }
            ]
        },
        1,
        { privateMacros: true }
    );
    expect(view.SliceThickness).toBe(2);
    expect(view.EchoTime).toBe(3);
    expect(view.Alphabetic).toBeUndefined();
});
