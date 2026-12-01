import dcmjs from "../src/index.js";

const { BitArray, datasetToBuffer, DicomMessage, DicomMetaDictionary } =
    dcmjs.data;
const { Segmentation } = dcmjs.derivations;
const { Normalizer } = dcmjs.normalizers;
const CornerstoneSegmentation = dcmjs.adapters.Cornerstone.Segmentation;
const { CTImage, EnhancedCTImage } = DicomMetaDictionary.sopClassUIDsByName;
const uidPrefix = "1.2.826.0.1.3680043.10.543";
const segment = {
    SegmentLabel: "Synthetic mask",
    SegmentAlgorithmType: "MANUAL",
    SegmentedPropertyCategoryCodeSequence: {
        CodeValue: "49755003",
        CodingSchemeDesignator: "SCT",
        CodeMeaning: "Morphologically Altered Structure"
    },
    SegmentedPropertyTypeCodeSequence: {
        CodeValue: "108369006",
        CodingSchemeDesignator: "SCT",
        CodeMeaning: "Neoplasm"
    }
};
const orders = [
    ["ascending", [3, 8, 13]],
    ["descending", [13, 8, 3]],
    ["mixed", [8, 13, 3]]
];

function slice(z) {
    return {
        SOPClassUID: CTImage,
        SOPInstanceUID: `${uidPrefix}.4.${z}`,
        StudyInstanceUID: `${uidPrefix}.1`,
        SeriesInstanceUID: `${uidPrefix}.2`,
        FrameOfReferenceUID: `${uidPrefix}.3`,
        Modality: "CT",
        Rows: 2,
        Columns: 2,
        BitsAllocated: 16,
        BitsStored: 16,
        HighBit: 15,
        PixelRepresentation: 1,
        SamplesPerPixel: 1,
        PhotometricInterpretation: "MONOCHROME2",
        ImagePositionPatient: [0, 0, z],
        ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
        PixelSpacing: [1, 1],
        PixelData: new Uint16Array(4).fill(z).buffer,
        _vrMap: { PixelData: "OW" },
        _meta: {}
    };
}

function expectSource(frame, source, frameNumber) {
    expect(
        frame.PlanePositionSequence.ImagePositionPatient.map(Number)
    ).toEqual(source.ImagePositionPatient);
    const reference = frame.DerivationImageSequence.SourceImageSequence;
    expect(reference.ReferencedSOPClassUID).toBe(source.SOPClassUID);
    expect(reference.ReferencedSOPInstanceUID).toBe(source.SOPInstanceUID);
    expect(reference.ReferencedFrameNumber).toBe(frameNumber);
}

it.each(orders)("derives a SEG from %s input frame numbers", (_order, zs) => {
    const slices = zs.map(slice);
    const multiframe = Normalizer.normalizeToDataset(slices);
    expect(Array.from(new Uint16Array(multiframe.PixelData))).toEqual([
        13, 13, 13, 13, 8, 8, 8, 8, 3, 3, 3, 3
    ]);

    const seg = new Segmentation([multiframe], {
        includeSliceSpacing: true,
        referenceInputOrder: true
    });
    seg.setNumberOfFrames(2);
    seg.addSegmentFromLabelmap(
        segment,
        [Uint8Array.of(1, 0, 0, 0), Uint8Array.of(0, 0, 1, 0)],
        1,
        [3, 1]
    );

    const [first, second] = seg.dataset.PerFrameFunctionalGroupsSequence;
    expectSource(first, slices[2]);
    expectSource(second, slices[0]);
});

it("uses normalized frame numbers by default", () => {
    const slices = [3, 8, 13].map(slice);
    const seg = new Segmentation([Normalizer.normalizeToDataset(slices)]);
    seg.setNumberOfFrames(1);
    seg.addSegment(segment, Uint8Array.of(1, 0, 0, 0), [1]);
    expectSource(seg.dataset.PerFrameFunctionalGroupsSequence[0], slices[2]);
});

it("keeps native multiframe source numbers in input-order mode", () => {
    const slices = [3, 8, 13].map(slice);
    const multiframe = {
        ...slices[0],
        SOPClassUID: EnhancedCTImage,
        NumberOfFrames: 3,
        PixelData: Uint16Array.from([3, 3, 3, 3, 8, 8, 8, 8, 13, 13, 13, 13])
            .buffer,
        PerFrameFunctionalGroupsSequence: slices.map(source => ({
            PlanePositionSequence: {
                ImagePositionPatient: source.ImagePositionPatient
            }
        }))
    };
    const seg = new Segmentation(
        [Normalizer.normalizeToDataset([multiframe])],
        {
            includeSliceSpacing: true,
            referenceInputOrder: true
        }
    );
    seg.setNumberOfFrames(1);
    seg.addSegment(segment, Uint8Array.of(1, 0, 0, 0), [3]);
    expectSource(
        seg.dataset.PerFrameFunctionalGroupsSequence[0],
        { ...multiframe, ImagePositionPatient: slices[2].ImagePositionPatient },
        3
    );
});

it.each(orders)(
    "round-trips Cornerstone SEG in %s stack order",
    async (_order, zs) => {
        const slices = zs.map(slice);
        const images = slices.map(dataset => ({
            imageId: dataset.SOPInstanceUID,
            data: { byteArray: new Uint8Array(datasetToBuffer(dataset)) }
        }));
        const labelmaps3D = {
            metadata: [undefined, segment],
            labelmaps2D: [
                {
                    segmentsOnLabelmap: [1],
                    pixelData: Uint8Array.of(1, 0, 0, 0)
                },
                undefined,
                {
                    segmentsOnLabelmap: [1],
                    pixelData: Uint8Array.of(0, 0, 1, 0)
                }
            ]
        };
        const blob = CornerstoneSegmentation.generateSegmentation(
            images,
            labelmaps3D,
            {
                includeSliceSpacing: true,
                rleEncode: false
            }
        );
        const { dict } = DicomMessage.readFile(await blob.arrayBuffer());
        const seg = DicomMetaDictionary.naturalizeDataset(dict);
        expect(seg.NumberOfFrames).toBe(2);
        const [first, second] = seg.PerFrameFunctionalGroupsSequence;
        expectSource(first, slices[0]);
        expectSource(second, slices[2]);
        expect(
            Array.from(BitArray.unpack(seg.PixelData[0]).slice(0, 8))
        ).toEqual([255, 0, 0, 0, 0, 0, 255, 0]);
    }
);
