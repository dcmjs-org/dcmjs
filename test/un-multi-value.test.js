import dcmjs from "../src/index.js";
import { EXPLICIT_LITTLE_ENDIAN } from "../src/constants/dicom.js";
import { fromPart10 } from "../src/eventStream/fromPart10.js";
import { fromPart10Stream } from "../src/eventStream/fromPart10Stream.js";
import { CollectorListener } from "../src/eventStream/CollectorListener.js";

const { DicomDict, DicomMessage } = dcmjs.data;
const { AsyncDicomReader } = dcmjs.async;

DicomDict.setDicomMessageClass(DicomMessage);

const LENGTH_32_VRS = ["UN", "UC"];

/**
 * Part 10 in Explicit VR Little Endian with one element. `wireVr` is the VR
 * in the file: the real VR of the tag, or UN.
 */
function createPart10WithElement(tagHex, wireVr, text) {
    const head = new DicomDict({
        "00020010": { vr: "UI", Value: [EXPLICIT_LITTLE_ENDIAN] }
    });
    const u16 = v => [v & 0xff, v >> 8];
    const u32 = v => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24];
    const ascii = s => [...s].map(c => c.charCodeAt(0));
    const value = ascii(text.length % 2 ? text + " " : text);
    const bytes = [
        ...u16(parseInt(tagHex.slice(0, 4), 16)),
        ...u16(parseInt(tagHex.slice(4), 16)),
        ...ascii(wireVr),
        ...(LENGTH_32_VRS.includes(wireVr)
            ? [0, 0, ...u32(value.length)]
            : u16(value.length)),
        ...value
    ];
    const headBytes = new Uint8Array(head.write());
    const out = new Uint8Array(headBytes.length + bytes.length);
    out.set(headBytes);
    out.set(bytes, headBytes.length);
    return out.buffer;
}

// sync, async, and the event-stream readers (buffered and streamed)
async function readAll(part10) {
    const reader = new AsyncDicomReader();
    reader.stream.addBuffer(new Uint8Array(part10));
    reader.stream.setComplete();
    const buffered = new CollectorListener();
    await fromPart10(part10.slice(0), buffered);
    const streamed = new CollectorListener();
    await fromPart10Stream(part10.slice(0), streamed);
    return {
        sync: DicomMessage.readFile(part10).dict,
        async: (await reader.readFile()).dict,
        fromPart10: buffered.result.dict,
        fromPart10Stream: streamed.result.dict
    };
}

/**
 * An Explicit VR element can have the VR UN when a system on the way did not
 * know the tag. The readers then take the VR from the dictionary. The values
 * must be the same as when the file has the real VR.
 */
describe("a multi-valued element that the file writes as UN", () => {
    test.each([
        ["DA", "00181200", "20200101\\20210202", 2],
        ["TM", "00181201", "101010\\111111", 2],
        ["DT", "0008002A", "20200101101010\\20210202111111", 2],
        ["LO", "00080070", "one\\two", 2],
        ["SH", "00080050", "a\\b", 2],
        ["AE", "00080054", "AE1\\AE2", 2],
        ["AS", "00101010", "030Y\\031Y", 2],
        ["UC", "00080119", "one\\two", 2],
        ["CS", "00080061", "CT\\PT", 2],
        ["UI", "0008001A", "1.2.3\\1.2.4", 2],
        ["PN", "0008009C", "A^B\\C^D", 2],
        ["DS", "00200037", "1\\0\\0\\0\\1\\0", 6],
        ["IS", "00541201", "2\\3", 2]
    ])(
        "%s (%s): all readers give the values of the real VR",
        async (vr, tag, text, count) => {
            const real = await readAll(createPart10WithElement(tag, vr, text));
            const un = await readAll(createPart10WithElement(tag, "UN", text));
            for (const reader of Object.keys(real)) {
                const context = `${reader} ${vr}`;
                expect([context, real[reader][tag].Value.length]).toEqual([
                    context,
                    count
                ]);
                expect([context, un[reader][tag].vr]).toEqual([context, vr]);
                expect([context, un[reader][tag].Value]).toEqual([
                    context,
                    real[reader][tag].Value
                ]);
            }
        }
    );

    test("the sync reader writes back a multi-valued DA that was UN", () => {
        const part10 = createPart10WithElement(
            "00181200",
            "UN",
            "20200101\\20210202"
        );
        const written = DicomMessage.readFile(part10).write();
        expect(DicomMessage.readFile(written).dict["00181200"]).toMatchObject({
            vr: "DA",
            Value: ["20200101", "20210202"]
        });
    });
});
