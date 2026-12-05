import {
    DeflatedReadBufferStream,
    ReadBufferStream,
    DEFLATED_EXPLICIT_LITTLE_ENDIAN,
    EXPLICIT_LITTLE_ENDIAN,
    IMPLICIT_LITTLE_ENDIAN,
    VM_DELIMITER,
    TagHex,
    resolveCharsetDecoder,
    UNDEFINED_LENGTH,
    VALID_VRS,
    DicomMetaDictionary,
    Tag,
    log,
    ValueRepresentation,
    singleVRs,
    isEncapsulatedSyntax,
    normalizeSyntax,
    writeDataSet,
    writeTagObject,
    getTagWriteValues,
    isUnSequenceValue
} from "@dcmjs-org/core";
import { DicomDict } from "./DicomDict.js";

// Relocated to @dcmjs-org/core (constants/dicom.js); re-exported here because it
// has always lived on this module's surface.
export { singleVRs };

export class DicomMessage {
    static read(
        bufferStream,
        syntax,
        ignoreErrors,
        untilTag = null,
        includeUntilTagValue = false
    ) {
        log.warn("DicomMessage.read to be deprecated after dcmjs 0.24.x");
        return this._read(bufferStream, syntax, {
            ignoreErrors: ignoreErrors,
            untilTag: untilTag,
            includeUntilTagValue: includeUntilTagValue
        });
    }

    static readTag(
        bufferStream,
        syntax,
        untilTag = null,
        includeUntilTagValue = false
    ) {
        log.warn("DicomMessage.readTag to be deprecated after dcmjs 0.24.x");
        return this._readTag(bufferStream, syntax, {
            untilTag: untilTag,
            includeUntilTagValue: includeUntilTagValue
        });
    }

    static _read(
        bufferStream,
        syntax,
        options = {
            ignoreErrors: false,
            untilTag: null,
            includeUntilTagValue: false,
            stopOnGreaterTag: false
        }
    ) {
        const { ignoreErrors, untilTag, stopOnGreaterTag } = options;
        var dict = {};
        // Options threaded per element so context read earlier in the dataset
        // (PixelRepresentation, needed for "xs" US-vs-SS resolution) is
        // available to later elements. (0028,0103) precedes every "xs" tag in
        // tag order, so it is resolved before it is needed.
        let readOptions = options;
        try {
            let previousTagOffset;
            while (!bufferStream.end()) {
                previousTagOffset = bufferStream.offset;
                const readInfo = DicomMessage._readTag(
                    bufferStream,
                    syntax,
                    readOptions
                );
                const cleanTagString = readInfo.tag.toCleanString();
                if (untilTag && stopOnGreaterTag && cleanTagString > untilTag) {
                    bufferStream.offset = previousTagOffset;
                    break;
                }
                if (cleanTagString === TagHex.SpecificCharacterSet) {
                    const decoder = resolveCharsetDecoder(readInfo.values, {
                        ignoreErrors
                    });
                    if (decoder) {
                        bufferStream.setDecoder(decoder);
                    }
                    readInfo.values = ["ISO_IR 192"]; // change SpecificCharacterSet to UTF-8
                }

                // the upsert: value accessors (PN) are added on read
                dict[cleanTagString] = {
                    vr: readInfo.vr.type,
                    Value: ValueRepresentation.addValueAccessorsFor(
                        readInfo.vr.type,
                        readInfo.values
                    )
                };
                dict[cleanTagString]._rawValue = readInfo.rawValues;

                if (
                    cleanTagString === TagHex.PixelRepresentation &&
                    readInfo.values &&
                    readInfo.values.length > 0
                ) {
                    readOptions = {
                        ...readOptions,
                        pixelRepresentation: readInfo.values[0]
                    };
                }

                if (untilTag && untilTag === cleanTagString) {
                    break;
                }
            }
            return dict;
        } catch (err) {
            if (ignoreErrors) {
                log.warn("WARN:", err);
                return dict;
            }
            throw err;
        }
    }

    // Relocated to @dcmjs-org/core (core/normalizeSyntax.js, which already held
    // the extracted copy); kept as a delegating static surface.
    static _normalizeSyntax(syntax) {
        return normalizeSyntax(syntax);
    }

    // Relocated to @dcmjs-org/core (constants/dicom.js, next to the syntax
    // table it reads); kept as a delegating static surface.
    static isEncapsulated(syntax) {
        return isEncapsulatedSyntax(syntax);
    }

    /**
     * Sniffs the transfer syntax of a bare (meta-less) dataset: if bytes
     * 4-5 of the first element header form a valid explicit VR code the
     * dataset is Explicit Little Endian, otherwise Implicit Little Endian.
     */
    static _detectBareSyntax(stream) {
        if (stream.size < stream.offset + 8) {
            return EXPLICIT_LITTLE_ENDIAN;
        }
        const vrStr =
            String.fromCharCode(stream.view.getUint8(stream.offset + 4)) +
            String.fromCharCode(stream.view.getUint8(stream.offset + 5));
        return VALID_VRS.has(vrStr)
            ? EXPLICIT_LITTLE_ENDIAN
            : IMPLICIT_LITTLE_ENDIAN;
    }

    /**
     * Walks the File Meta group element by element, and stops at the first
     * tag after group 0002. Used when (0002,0000) is missing or overstated.
     */
    static _readMetaGroupStructurally(stream, syntax) {
        return DicomMessage._read(stream, syntax, {
            untilTag: "00030000",
            stopOnGreaterTag: true,
            ignoreErrors: true
        });
    }

    /**
     * Reads a Part 10 buffer into a DicomDict.
     *
     * `allowMissingHeader: true` (issue #93) is an explicit opt-in that also
     * accepts inputs without a Part 10 header:
     *   - full Part 10 (preamble + DICM): read as usual;
     *   - no preamble, File Meta first (group 0002 at byte 0): the File Meta
     *     parse starts at byte 0, and (0002,0000) can be absent;
     *   - bare dataset (DIMSE-style, no File Meta): parsed as a raw dataset,
     *     Explicit Little Endian unless the first element header shows
     *     implicit VR (see _detectBareSyntax).
     *
     * Set `unSequenceItemSyntax: "file"` to read items in undefined-length
     * UN sequences using the dataset's transfer syntax. The default is
     * Implicit VR Little Endian, as required by PS3.5 section 6.2.2.
     *
     * File Meta group length (0002,0000): an overstated value pulls dataset
     * elements into the meta header and puts the body start at the wrong
     * offset. When the declared window holds any tag outside group 0002, the
     * reader logs a warning and re-walks the group structurally, so the body
     * starts at the first element after the File Meta group. An understated
     * value holds only group 0002 elements, and the reader uses it as-is.
     */
    static readFile(
        buffer,
        options = {
            ignoreErrors: false,
            untilTag: null,
            includeUntilTagValue: false,
            noCopy: false,
            forceStoreRaw: false,
            // issue #93 opt-in: accept preamble-less / meta-less inputs
            allowMissingHeader: false
        }
    ) {
        const { unSequenceItemSyntax } = options;
        if (
            unSequenceItemSyntax !== undefined &&
            unSequenceItemSyntax !== "implicit" &&
            unSequenceItemSyntax !== "file"
        ) {
            throw new TypeError('unSequenceItemSyntax must be "implicit" or "file"');
        }
        var stream = new ReadBufferStream(buffer, {
                noCopy: options.noCopy
            }),
            useSyntax = EXPLICIT_LITTLE_ENDIAN;
        stream.reset();
        if (!options.allowMissingHeader) {
            stream.increment(128);
            if (stream.readAsciiString(4) !== "DICM") {
                throw new Error(
                    "Invalid DICOM file, expected header is missing"
                );
            }
        } else {
            // allowMissingHeader (issue #93): see the doc comment above.
            let hasPart10Header = false;
            if (stream.size >= 132) {
                stream.increment(128);
                hasPart10Header = stream.readAsciiString(4) === "DICM";
                if (!hasPart10Header) {
                    stream.reset();
                }
            }
            if (!hasPart10Header) {
                const firstGroup =
                    stream.size >= 8 ? stream.view.getUint16(0, true) : -1;
                if (firstGroup !== 0x0002) {
                    // Bare dataset: no meta group to read at all.
                    const bareSyntax = DicomMessage._detectBareSyntax(stream);
                    const bareDict = new DicomDict({});
                    bareDict.dict = DicomMessage._read(
                        stream,
                        bareSyntax,
                        options
                    );
                    return bareDict;
                }
                // Preamble-less with FMI: fall through, meta parse at 0.
            }
        }

        // save position before reading first tag
        var metaStartPos = stream.offset;

        // read the first tag to check if it's the meta length tag
        var el = DicomMessage._readTag(stream, useSyntax);

        var metaHeader = {};
        if (el.tag.cleanString !== TagHex.FileMetaInformationGroupLength) {
            // meta length tag is missing (allowed by allowMissingHeader)
            if (!options.ignoreErrors && !options.allowMissingHeader) {
                throw new Error(
                    "Invalid DICOM file, meta length tag is malformed or not present."
                );
            }

            stream.offset = metaStartPos;
            metaHeader = DicomMessage._readMetaGroupStructurally(
                stream,
                useSyntax
            );
        } else {
            // meta length tag is present; save the position right after it
            var metaBodyPos = stream.offset;
            var metaLength = el.values[0];

            // read header buffer using the specified meta length
            var metaStream = stream.more(metaLength);
            metaHeader = DicomMessage._read(metaStream, useSyntax, options);

            // overstated (0002,0000): see the doc comment above
            if (Object.keys(metaHeader).some(tag => !tag.startsWith("0002"))) {
                log.warn(
                    "Invalid DICOM file, meta group length (0002,0000) extends past the end of the File Meta group. Re-reading the meta header structurally."
                );

                stream.offset = metaBodyPos;
                metaHeader = DicomMessage._readMetaGroupStructurally(
                    stream,
                    useSyntax
                );
            }
        }

        //get the syntax
        var mainSyntax = metaHeader[TagHex.TransferSyntaxUID].Value[0];

        //in case of deflated dataset, decompress and continue
        if (mainSyntax === DEFLATED_EXPLICIT_LITTLE_ENDIAN) {
            stream = new DeflatedReadBufferStream(stream, {
                noCopy: options.noCopy
            });
        }

        mainSyntax = DicomMessage._normalizeSyntax(mainSyntax);
        var objects = DicomMessage._read(stream, mainSyntax, options);

        var dicomDict = new DicomDict(metaHeader);
        dicomDict.dict = objects;

        return dicomDict;
    }

    // Relocated to @dcmjs-org/core (core/writeCore.js); kept as a delegating
    // static surface.
    static writeTagObject(stream, tagString, vr, values, syntax, writeOptions) {
        writeTagObject(stream, tagString, vr, values, syntax, writeOptions);
    }

    // Relocated to @dcmjs-org/core as writeDataSet (core/writeCore.js); kept
    // as a delegating static surface.
    static write(jsonObjects, useStream, syntax, writeOptions) {
        return writeDataSet(jsonObjects, useStream, syntax, writeOptions);
    }

    // Relocated to @dcmjs-org/core as getTagWriteValues (core/writeCore.js);
    // kept as a delegating static surface.
    static _getTagWriteValues(vrType, tagObject) {
        return getTagWriteValues(vrType, tagObject);
    }

    /**
     * Resolves the dictionary meta-VR "xs" ("US or SS") via
     * PixelRepresentation (0028,0103), per PS3.5: SS when the value is 1,
     * US otherwise (including when it is absent). Every read path — sync
     * and async — must use this one resolution.
     */
    static resolveXsVrType(pixelRepresentation) {
        return pixelRepresentation === 1 ? "SS" : "US";
    }

    static _readTag(
        stream,
        syntax,
        options = {
            untilTag: null,
            includeUntilTagValue: false
        }
    ) {
        const { untilTag, includeUntilTagValue } = options;
        var implicit = syntax == IMPLICIT_LITTLE_ENDIAN ? true : false,
            isLittleEndian =
                syntax == IMPLICIT_LITTLE_ENDIAN ||
                syntax == EXPLICIT_LITTLE_ENDIAN
                    ? true
                    : false;

        var oldEndian = stream.isLittleEndian;
        stream.setEndian(isLittleEndian);
        var tag = Tag.readTag(stream);

        if (untilTag === tag.toCleanString() && untilTag !== null) {
            if (!includeUntilTagValue) {
                return { tag: tag, vr: 0, values: 0 };
            }
        }

        var length = null,
            vr = null,
            vrType,
            wireVrType = null;

        if (implicit) {
            length = stream.readUint32();
            var elementData = DicomMessage.lookupTag(tag);
            if (elementData) {
                vrType = elementData.vr;
                if (vrType === "xs") {
                    // The dictionary meta-VR "xs" ("US or SS") resolves via
                    // PixelRepresentation (PS3.5). _read threads the parsed
                    // value through options.pixelRepresentation;
                    // (0028,0103) precedes every xs tag in tag order.
                    vrType = DicomMessage.resolveXsVrType(
                        options.pixelRepresentation
                    );
                }
            } else {
                //unknown tag
                if (length == UNDEFINED_LENGTH) {
                    vrType = "SQ";
                } else if (tag.isPixelDataTag()) {
                    vrType = "OW";
                } else if (tag.isPrivateCreator()) {
                    vrType = "LO";
                } else {
                    vrType = "UN";
                }
            }
            vr = ValueRepresentation.createByTypeString(vrType);
        } else {
            vrType = stream.readVR();
            wireVrType = vrType;

            if (
                vrType === "UN" &&
                DicomMessage.lookupTag(tag) &&
                DicomMessage.lookupTag(tag).vr
            ) {
                vrType = DicomMessage.lookupTag(tag).vr;
                if (vrType === "xs") {
                    // Same PixelRepresentation-driven US/SS resolution for
                    // explicit-VR UN elements whose dictionary VR is "xs".
                    vrType = DicomMessage.resolveXsVrType(
                        options.pixelRepresentation
                    );
                }

                vr = ValueRepresentation.parseUnknownVr(vrType);
            } else {
                vr = ValueRepresentation.createByTypeString(vrType);
            }

            if (wireVrType === "UN" || vr.isLength32()) {
                stream.increment(2);
                length = stream.readUint32();
            } else {
                length = stream.readUint16();
            }
        }

        if (
            options.checkItemLength &&
            length !== UNDEFINED_LENGTH &&
            length > stream.endOffset - stream.offset
        ) {
            throw new Error("Element length exceeds UN sequence item length");
        }

        let readSyntax = syntax;
        const undefinedUnSequence =
            wireVrType === "UN" && length === UNDEFINED_LENGTH;
        if (undefinedUnSequence) {
            vr = ValueRepresentation.createByTypeString("SQ");
            if (options.unSequenceItemSyntax !== "file") {
                readSyntax = IMPLICIT_LITTLE_ENDIAN;
                stream.setEndian(true);
            }
        } else if (
            wireVrType === "UN" &&
            isUnSequenceValue(stream.view, stream.offset, length, vr.type)
        ) {
            vr = ValueRepresentation.createByTypeString("SQ");
            readSyntax = IMPLICIT_LITTLE_ENDIAN;
            stream.setEndian(true); // the items are LE in a BE body too
        }

        var values = [];
        var rawValues = [];
        if (vr.isBinary() && length > vr.maxLength && !vr.noMultiple) {
            var times = length / vr.maxLength,
                i = 0;
            while (i++ < times) {
                const { rawValue, value } = vr.read(
                    stream,
                    vr.maxLength,
                    readSyntax,
                    options
                );
                rawValues.push(rawValue);
                values.push(value);
            }
        } else {
            // core's SQ reader parses each item with options.readItem
            const readOptions =
                vr.type === "SQ"
                    ? {
                          ...options,
                          readItem: (itemStream, itemSyntax) =>
                              DicomMessage._read(itemStream, itemSyntax, {
                                  unSequenceItemSyntax:
                                      options.unSequenceItemSyntax,
                                  checkItemLength: undefinedUnSequence
                              })
                      }
                    : options;
            const { rawValue, value } =
                vr.read(stream, length, readSyntax, readOptions) || {};
            if (!vr.isBinary() && singleVRs.indexOf(vr.type) == -1) {
                rawValues = rawValue;
                values = value;
                if (typeof value === "string") {
                    const delimiterChar = String.fromCharCode(VM_DELIMITER);
                    rawValues = vr.dropPadByte(rawValue.split(delimiterChar));
                    values = vr.dropPadByte(value.split(delimiterChar));
                }
            } else if (vr.type == "SQ") {
                rawValues = rawValue;
                values = value;
            } else if (vr.type == "OW" || vr.type == "OB") {
                rawValues = rawValue;
                values = value;
            } else {
                Array.isArray(value) ? (values = value) : values.push(value);
                Array.isArray(rawValue)
                    ? (rawValues = rawValue)
                    : rawValues.push(rawValue);
            }
        }
        stream.setEndian(oldEndian);

        const retObj = { tag: tag, vr: vr };
        retObj.values = values;
        retObj.rawValues = rawValues;
        return retObj;
    }

    // Relocated to DicomMetaDictionary.lookupTag in @dcmjs-org/core; kept as a
    // delegating static because it has always lived on this class's surface.
    static lookupTag(tag) {
        return DicomMetaDictionary.lookupTag(tag);
    }
}

DicomDict.setDicomMessageClass(DicomMessage);
