import dcmjs from "../src/index.js";
import { fromPart10 } from "../src/eventStream/fromPart10.js";
import { CollectorListener } from "../src/eventStream/CollectorListener.js";
import { EXPLICIT_LITTLE_ENDIAN } from "../src/constants/dicom.js";

const { DicomDict, DicomMessage, DicomMetaDictionary } = dcmjs.data;
const { AsyncDicomReader } = dcmjs.async;

// PS3.5 Table 6.2-1: only a trailing space is padding. A trailing CR, LF
// or FF is text. The writer adds a pad space to an odd length.
const CASES = [
    {
        vr: "ST",
        tag: "00080081",
        keyword: "InstitutionAddress",
        value: "A\r",
        read: "A\r"
    },
    {
        vr: "LT",
        tag: "00104000",
        keyword: "PatientComments",
        value: "B\n\f",
        read: "B\n\f"
    },
    {
        vr: "UT",
        tag: "0040A160",
        keyword: "TextValue",
        value: "C\r\n\r\n ",
        read: "C\r\n\r\n"
    },
    {
        vr: "TM",
        tag: "00080030",
        keyword: "StudyTime",
        value: "120000 ",
        read: "120000"
    }
];

function writeFile() {
    const dicomDict = new DicomDict({
        "00020010": { vr: "UI", Value: [EXPLICIT_LITTLE_ENDIAN] },
        "00020002": { vr: "UI", Value: ["1.2.840.10008.5.1.4.1.1.88.11"] },
        "00020003": { vr: "UI", Value: ["1.2.3.4"] }
    });
    dicomDict.dict = Object.fromEntries(
        CASES.map(({ tag, vr, value }) => [tag, { vr, Value: [value] }])
    );
    return dicomDict.write();
}

async function readAsync(buffer) {
    const reader = new AsyncDicomReader();
    reader.stream.addBuffer(buffer);
    reader.stream.setComplete();
    return (await reader.readFile()).dict;
}

async function readEventStream(buffer) {
    const listener = new CollectorListener();
    await fromPart10(buffer, listener);
    return listener.result.dict;
}

describe("text values keep trailing control characters on read (#617)", () => {
    test.each([
        ["DicomMessage", b => DicomMessage.readFile(b).dict],
        ["AsyncDicomReader", readAsync],
        ["fromPart10", readEventStream]
    ])("%s", async (_name, read) => {
        const dict = await read(writeFile());
        const naturalized = DicomMetaDictionary.naturalizeDataset(dict);

        for (const { tag, keyword, read: expected } of CASES) {
            expect(dict[tag].Value).toEqual([expected]);
            expect(naturalized[keyword]).toEqual(expected);
        }
    });
});
