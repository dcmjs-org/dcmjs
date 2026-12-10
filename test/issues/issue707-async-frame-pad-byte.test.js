/**
 * #707: https://github.com/dcmjs-org/dcmjs/issues/707
 *   AsyncDicomReader threw "Invalid frame length" for uncompressed Pixel
 *   Data of more than one frame that ends with a pad byte.
 *
 *   A Value Field has an even number of bytes (PS3.5 7.1.1). The frames of
 *   Native Pixel Data are not padded: they follow each other, and one pad
 *   byte comes after the last frame when the total is odd (PS3.5 8.1.1).
 *   3 frames of 3 x 3 pixels at 8 bits are 27 bytes, stored as 28.
 */
import dcmjs from "../../src/index.js";
import { createSampleDicom } from "../helper/sampleDicomPart10.js";
import { TagHex } from "../../src/constants/dicom.js";

const { DicomDict, DicomMessage } = dcmjs.data;
const { AsyncDicomReader } = dcmjs.async;

const EXPLICIT_LITTLE_ENDIAN = "1.2.840.10008.1.2.1";
const EXPLICIT_BIG_ENDIAN = "1.2.840.10008.1.2.2";
// A private creator in a group after Pixel Data (7FE0,0010)
const ELEMENT_AFTER_PIXEL_DATA = "7FE10010";

const FRAMES = 3;
const FRAME_BYTES = 9; // 3 x 3 pixels, 8 bits
const PIXELS = Uint8Array.from(
    { length: FRAMES * FRAME_BYTES },
    (_, i) => i + 1
);

/** A Part 10 file with 27 bytes of Pixel Data and the pad byte: 28 bytes. */
function oddTotalFile(transferSyntax, pixelDataVr) {
    const dicomDict = new DicomDict({
        [TagHex.TransferSyntaxUID]: { vr: "UI", Value: [transferSyntax] },
        [TagHex.MediaStorageSOPClassUID]: {
            vr: "UI",
            Value: ["1.2.840.10008.5.1.4.1.1.7"]
        },
        [TagHex.MediaStorageSOPInstanceUID]: { vr: "UI", Value: ["1.2.3"] }
    });
    dicomDict.upsertTag(TagHex.SamplesPerPixel, "US", [1]);
    dicomDict.upsertTag(TagHex.NumberOfFrames, "IS", [String(FRAMES)]);
    dicomDict.upsertTag(TagHex.Rows, "US", [3]);
    dicomDict.upsertTag(TagHex.Columns, "US", [3]);
    dicomDict.upsertTag(TagHex.BitsAllocated, "US", [8]);
    // The pad byte is given here, so that the last OW word is whole
    const padded = new Uint8Array(PIXELS.byteLength + 1);
    padded.set(PIXELS);
    dicomDict.upsertTag(TagHex.PixelData, pixelDataVr, [padded.buffer]);
    // an element after Pixel Data: the reader must be at its start
    dicomDict.upsertTag(ELEMENT_AFTER_PIXEL_DATA, "LO", ["AFTER"]);
    return dicomDict.write();
}

/** Reads `buffer` with AsyncDicomReader, given in chunks of `chunkSize` bytes. */
async function asyncRead(buffer, chunkSize = buffer.byteLength) {
    const reader = new AsyncDicomReader();
    const done = reader.readFile();
    for (let offset = 0; offset < buffer.byteLength; offset += chunkSize) {
        reader.stream.addBuffer(buffer.slice(offset, offset + chunkSize));
        await new Promise(resolve => setImmediate(resolve));
    }
    reader.stream.setComplete();
    await done;
    return reader.dict;
}

/** The bytes of each frame: AsyncDicomReader gives a list of fragments for a frame. */
function frameBytes(pixelData) {
    return pixelData.Value.map(frame =>
        frame.flatMap(fragment => Array.from(new Uint8Array(fragment)))
    );
}

describe("issue #707: AsyncDicomReader reads Pixel Data that ends with a pad byte", () => {
    const expectedFrames = Array.from({ length: FRAMES }, (_, frame) =>
        Array.from(
            PIXELS.subarray(frame * FRAME_BYTES, (frame + 1) * FRAME_BYTES)
        )
    );

    for (const [syntaxName, transferSyntax] of [
        ["Explicit VR Little Endian", EXPLICIT_LITTLE_ENDIAN],
        ["Explicit VR Big Endian", EXPLICIT_BIG_ENDIAN]
    ]) {
        for (const vr of ["OB", "OW"]) {
            it(`${syntaxName}, ${vr}: gives each frame without the pad byte`, async () => {
                const file = oddTotalFile(transferSyntax, vr);

                // The file is correct: the sync reader reads the 28 bytes
                const [syncValue] =
                    DicomMessage.readFile(file).dict[TagHex.PixelData].Value;
                expect(syncValue.byteLength).toBe(PIXELS.byteLength + 1);

                const dict = await asyncRead(file);
                expect(frameBytes(dict[TagHex.PixelData])).toEqual(
                    expectedFrames
                );
                expect(dict[ELEMENT_AFTER_PIXEL_DATA].Value).toEqual(["AFTER"]);
            });
        }
    }

    it("reads the frames and the pad byte from a stream of small chunks", async () => {
        const dict = await asyncRead(
            oddTotalFile(EXPLICIT_LITTLE_ENDIAN, "OB"),
            5
        );
        expect(frameBytes(dict[TagHex.PixelData])).toEqual(expectedFrames);
        expect(dict[ELEMENT_AFTER_PIXEL_DATA].Value).toEqual(["AFTER"]);
    });

    it("still throws for an even length that one pad byte does not explain", async () => {
        // 3 frames of 10 bytes are 30 bytes; 32 is not 30 and not 30 + 1
        const length = 32;
        const buffer = createSampleDicom(
            {
                dict: {
                    [TagHex.Rows]: { vr: "US", Value: [5] },
                    [TagHex.Columns]: { vr: "US", Value: [2] },
                    [TagHex.NumberOfFrames]: {
                        vr: "IS",
                        Value: [String(FRAMES)]
                    }
                }
            },
            { pixelData: [new ArrayBuffer(length)], pixelDataLength: length }
        );
        await expect(asyncRead(buffer)).rejects.toThrow(/Invalid frame length/);
    });
});
