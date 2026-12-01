import dcmjs from "../src/index.js";
import log from "../src/log.js";

const { DicomDict, DicomMessage, DicomMetaDictionary } = dcmjs.data;

const META = {
    "00020010": { vr: "UI", Value: ["1.2.840.10008.1.2.1"] },
    "00020002": { vr: "UI", Value: ["1.2.840.10008.5.1.4.1.1.7"] },
    "00020003": { vr: "UI", Value: ["1.2.3"] }
};
const UN_BYTES = [1, 2, 3, 4, 5, 6, 7, 8];

// A Part 10 file with a private creator and private LO, SQ, UN-sequence and
// UN-bytes elements, read back as a dict (#691).
function readPrivateDict() {
    const dicomDict = new DicomDict(META);
    dicomDict.upsertTag("00080060", "CS", ["OT"]);
    dicomDict.upsertTag("00090010", "LO", ["TEST"]);
    dicomDict.upsertTag("00091010", "LO", ["VALUE"]);
    dicomDict.upsertTag("00091011", "SQ", [
        {
            "00080060": { vr: "CS", Value: ["MR"] },
            "00091012": { vr: "LO", Value: ["INNER"] }
        }
    ]);
    // a UN element with item objects is written, and read back, as a sequence
    dicomDict.upsertTag("00091013", "UN", [
        { "00091014": { vr: "LO", Value: ["UN ITEM"] } }
    ]);
    dicomDict.upsertTag("00091015", "UN", [new Uint8Array(UN_BYTES).buffer]);
    return DicomMessage.readFile(dicomDict.write()).dict;
}

describe("naturalizeDataset and denaturalizeDataset keep private elements (#691)", () => {
    it("records the VR of an element with no dictionary entry", () => {
        const naturalized = DicomMetaDictionary.naturalizeDataset(
            readPrivateDict()
        );

        expect(naturalized["00091010"]).toBe("VALUE");
        expect(naturalized._vrMap["00090010"]).toBe("LO");
        expect(naturalized._vrMap["00091010"]).toBe("LO");
        expect(naturalized._vrMap["00091011"]).toBe("SQ");
        expect(naturalized._vrMap["00091015"]).toBe("UN");
        expect(naturalized.Modality).toBe("OT");
        expect(naturalized._vrMap.Modality).toBeUndefined();
    });

    it("round trips private LO, SQ and UN elements", () => {
        const dict = readPrivateDict();
        const denaturalized = DicomMetaDictionary.denaturalizeDataset(
            DicomMetaDictionary.naturalizeDataset(dict)
        );

        expect(denaturalized["00090010"]).toMatchObject({
            vr: "LO",
            Value: ["TEST"]
        });
        expect(denaturalized["00091010"]).toMatchObject({
            vr: "LO",
            Value: ["VALUE"]
        });

        const sequence = denaturalized["00091011"];
        expect(sequence.vr).toBe("SQ");
        expect(sequence.Value).toHaveLength(1);
        expect(sequence.Value[0]["00080060"]).toMatchObject({
            vr: "CS",
            Value: ["MR"]
        });
        expect(sequence.Value[0]["00091012"]).toMatchObject({
            vr: "LO",
            Value: ["INNER"]
        });

        const unSequence = denaturalized["00091013"];
        expect(unSequence.vr).toBe(dict["00091013"].vr);
        expect(unSequence.Value[0]["00091014"]).toMatchObject({
            vr: "LO",
            Value: ["UN ITEM"]
        });

        expect(denaturalized["00091015"].vr).toBe("UN");
        expect([...new Uint8Array(denaturalized["00091015"].Value[0])]).toEqual(
            UN_BYTES
        );
    });

    it("writes the denaturalized private elements to a file that reads back the same", () => {
        const denaturalized = DicomMetaDictionary.denaturalizeDataset(
            DicomMetaDictionary.naturalizeDataset(readPrivateDict())
        );
        const dicomDict = new DicomDict(META);
        dicomDict.dict = denaturalized;
        const reread = DicomMessage.readFile(dicomDict.write()).dict;

        expect(reread["00091010"].Value).toEqual(["VALUE"]);
        expect(reread["00091011"].Value[0]["00091012"].Value).toEqual([
            "INNER"
        ]);
        expect(reread["00091013"].Value[0]["00091014"].Value).toEqual([
            "UN ITEM"
        ]);
        expect([...new Uint8Array(reread["00091015"].Value[0])]).toEqual(
            UN_BYTES
        );
    });

    it("still drops a hex key that has no VR in _vrMap, with a warning", () => {
        const warn = jest.spyOn(log, "warn").mockImplementation(() => {});
        try {
            const denaturalized = DicomMetaDictionary.denaturalizeDataset({
                _vrMap: {},
                "00091010": "VALUE"
            });

            expect(denaturalized["00091010"]).toBeUndefined();
            expect(warn).toHaveBeenCalledWith(
                "Unknown name in dataset",
                "00091010",
                ":",
                "VALUE"
            );
        } finally {
            warn.mockRestore();
        }
    });
});
