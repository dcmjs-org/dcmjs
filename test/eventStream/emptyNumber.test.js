import dcmjs from "../../src/index.js";
import { NaturalizedListener } from "../../src/eventStream/NaturalizedListener";
import { fromPart10 } from "../../src/eventStream/fromPart10";

const { DicomDict, DicomMessage, DicomMetaDictionary } = dcmjs.data;

/** Part 10 bytes with a zero-length element of each binary number VR. */
function part10(syntax) {
    const dict = new DicomDict({ "00020010": { vr: "UI", Value: [syntax] } });
    dict.dict = {
        "00081161": { vr: "UL", Value: [] }, // SimpleFrameList, VM 1-n
        "00109431": { vr: "FL", Value: [] }, // ExaminedBodyThickness
        "00186020": { vr: "SL", Value: [] }, // ReferencePixelX0
        "00186024": { vr: "US", Value: [] }, // PhysicalUnitsXDirection
        "00189218": { vr: "FD", Value: [] }, // TagSpacingSecondDimension
        "00189219": { vr: "SS", Value: [] }, // TagAngleSecondAxis
        "00209165": { vr: "AT", Value: [] }, // DimensionIndexPointer
        "00280010": { vr: "US", Value: [512] } // Rows
    };
    return dict.write();
}

const expected = {
    SimpleFrameList: [],
    ExaminedBodyThickness: null,
    ReferencePixelX0: null,
    PhysicalUnitsXDirection: null,
    TagSpacingSecondDimension: null,
    TagAngleSecondAxis: null,
    DimensionIndexPointer: null,
    Rows: 512
};

describe("a zero-length binary number element has no value (NAT-U-VAL-1, -2)", () => {
    test.each(["1.2.840.10008.1.2", "1.2.840.10008.1.2.1"])(
        "the readers give no value, and both producers agree, %s",
        async syntax => {
            const read = DicomMessage.readFile(part10(syntax));
            for (const tag of [
                "00081161",
                "00109431",
                "00186020",
                "00186024",
                "00189218",
                "00189219",
                "00209165"
            ]) {
                expect(read.dict[tag].Value).toEqual([]);
            }
            expect(read.dict["00280010"].Value).toEqual([512]);
            expect(
                DicomMetaDictionary.naturalizeDataset(read.dict)
            ).toMatchObject(expected);

            const listener = new NaturalizedListener();
            await fromPart10(part10(syntax), listener);
            expect(listener.result).toMatchObject(expected);
        }
    );

    test("a read and a write keep the zero length", () => {
        const syntax = "1.2.840.10008.1.2.1";
        const read = DicomMessage.readFile(part10(syntax));
        const again = DicomMessage.readFile(read.write());
        expect(again.dict["00186024"].Value).toEqual([]);
        expect(again.dict["00109431"].Value).toEqual([]);
    });
});
