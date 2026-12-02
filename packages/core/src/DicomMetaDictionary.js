import {
    dictionary,
    lookupRegisteredTagByName,
    setKeywordLookup
} from "./dictionary.fast.js";
import { getAllStandardTagEntries } from "./dicom.lookup.js";
import log from "./log.js";
import { valueLength } from "./utilities/isMultiVM.js";
import BINARY_VRS from "./utilities/binaryVRs.js";
import { checkBinaryAs, isBinaryData } from "./utilities/binaryFragment.js";
import { createCharacterSetEncoder } from "./charset/registry.js";
import {
    explicitValue,
    explicitVr,
    inferVr
} from "./utilities/naturalValueVr.js";
import {
    binaryValue,
    sequenceValue,
    simpleValue
} from "./utilities/naturalValues.js";
import { ValueRepresentation } from "./ValueRepresentation.js";
import {
    isHexTag,
    isPrivateTag,
    flatPrivateVr,
    registeredTagEntry,
    placePrivateElements,
    expandPrivateBlocks
} from "./utilities/privateBlocks.js";
import { recordVr } from "./utilities/vrMap.js";
import {
    isOverlayKey,
    overlayItem,
    placeOverlayItems,
    denaturalizeOverlays
} from "./utilities/overlaySequence.js";
import { setPersonName } from "./utilities/naturalizedAttributes.js";
import {
    SopClasses,
    sopClassNamesByUID,
    registerSopClass
} from "./constants/sopClasses.js";

export const DEFAULT_DENATURALIZE_OPTIONS = Object.freeze({
    ignoreErrors: true
});
const defaultEncoder = new TextEncoder();

function unknownValue(value, encode) {
    const items = Array.isArray(value) ? value : [value];
    if (
        items.length === 1 &&
        (isBinaryData(items[0]) ||
            items[0]?.InlineBinary !== undefined ||
            items[0]?.BulkDataURI !== undefined)
    ) {
        return items;
    }
    const bytes = encode(items.map(item => String(item ?? "")).join("\\"));
    const padded = new Uint8Array(bytes.length + (bytes.length & 1));
    padded.set(bytes);
    if (bytes.length & 1) padded[bytes.length] = 0x20;
    return [padded.buffer];
}

/**
 * The naturalized value of one DICOM JSON element (see naturalizeDataset).
 */
function naturalizeElement(data, entry, options) {
    if (data.Value === undefined || data.Value === null) {
        // binary keeps its reference
        if (data.InlineBinary) {
            return { InlineBinary: data.InlineBinary };
        }
        if (data.BulkDataURI) {
            return { BulkDataURI: data.BulkDataURI };
        }
    }
    // a missing Value is empty, as an empty Value is (NAT-U-VAL-2)
    const values = data.Value ?? [];
    if (data.vr === "SQ") {
        return sequenceValue(
            values.map(item =>
                DicomMetaDictionary.naturalizeDataset(item, options)
            ),
            entry
        );
    }
    if (BINARY_VRS.has(data.vr)) {
        return binaryValue(values, options.binaryAs);
    }
    // the dictionary VM decides; no VM (a private or unknown element) gives
    // a list, as for VM > 1
    return ValueRepresentation.addValueAccessorsFor(
        data.vr,
        simpleValue(values, valueLength(entry))
    );
}

/** The own entry of `name`, so `constructor` and other prototype keys miss. */
function ownEntry(nameMap, name) {
    return Object.prototype.hasOwnProperty.call(nameMap, name)
        ? nameMap[name]
        : undefined;
}

export class DicomMetaDictionary {
    // intakes a custom dictionary that will be used to parse/denaturalize the dataset
    constructor(customDictionary) {
        this.customDictionary = customDictionary;
        this.customNameMap =
            DicomMetaDictionary._generateCustomNameMap(customDictionary);
    }

    /**
     * The dictionary entry for a Tag instance (punctuated-string keyed).
     * Relocated from DicomMessage.lookupTag, which now delegates here, so
     * the streaming decode core can resolve VRs without the legacy reader.
     */
    static lookupTag(tag) {
        return DicomMetaDictionary.dictionary[tag.toString()];
    }

    static punctuateTag(rawTag) {
        if (rawTag.indexOf(",") !== -1) {
            return rawTag;
        }
        if (rawTag.length === 8 && rawTag === rawTag.match(/[0-9a-fA-F]*/)[0]) {
            var tag = rawTag.toUpperCase();
            return "(" + tag.substring(0, 4) + "," + tag.substring(4, 8) + ")";
        }
    }

    static unpunctuateTag(tag) {
        if (tag.indexOf(",") === -1) {
            return tag;
        }
        return tag.substring(1, 10).replace(",", "");
    }

    static parseIntFromTag(tag) {
        const integerValue = parseInt(
            "0x" + DicomMetaDictionary.unpunctuateTag(tag)
        );
        return integerValue;
    }

    /**
     * The dictionary entry of a keyword: a standard keyword from `nameMap`
     * first, then a registerTag() name. registerTag() names are kept out of
     * the shared nameMap, so a read never changes global state.
     *
     * @param {string} name - A keyword
     * @param {object} [nameMap] - The name map to search first
     * @returns {{ tag: string, name: string, vr: string } | undefined}
     */
    static entryForName(name, nameMap = DicomMetaDictionary.nameMap) {
        return ownEntry(nameMap, name) || lookupRegisteredTagByName(name);
    }

    static tagAsIntegerFromName(name) {
        const item = DicomMetaDictionary.entryForName(name);
        if (item != undefined) {
            return this.parseIntFromTag(item.tag);
        } else {
            return undefined;
        }
    }

    // fixes some common errors in VRs
    // TODO: if this gets longer it could go in ValueRepresentation.js
    // or in a dedicated class
    static cleanDataset(dataset) {
        const cleanedDataset = {};
        Object.keys(dataset).forEach(tag => {
            const data = Object.assign({}, dataset[tag]);
            if (data.vr == "SQ") {
                const cleanedValues = [];
                Object.keys(data.Value).forEach(index => {
                    cleanedValues.push(
                        DicomMetaDictionary.cleanDataset(data.Value[index])
                    );
                });
                data.Value = cleanedValues;
            } else {
                // remove null characters from strings
                data.Value = Object.keys(data.Value).map(index => {
                    const item = data.Value[index];
                    if (item.constructor.name == "String") {
                        return item.replace(/\0/, "");
                    }
                    return item;
                });
            }
            cleanedDataset[tag] = data;
        });
        return cleanedDataset;
    }

    // unlike naturalizeDataset, this only
    // changes the names of the member variables
    // but leaves the values intact
    static namifyDataset(dataset) {
        var namedDataset = {};
        Object.keys(dataset).forEach(tag => {
            const data = Object.assign({}, dataset[tag]);
            if (data.vr == "SQ") {
                var namedValues = [];
                Object.keys(data.Value).forEach(index => {
                    namedValues.push(
                        DicomMetaDictionary.namifyDataset(data.Value[index])
                    );
                });
                data.Value = namedValues;
            }
            var punctuatedTag = DicomMetaDictionary.punctuateTag(tag);
            var entry = DicomMetaDictionary.dictionary[punctuatedTag];
            var name = tag;
            if (entry) {
                name = entry.name;
            }
            namedDataset[name] = data;
        });
        return namedDataset;
    }

    /**
     * Converts a DICOM JSON Model dataset to a naturalized dataset (1.0 rules):
     * - member names are dictionary keywords, not group/element tags;
     * - a value whose dictionary VM is "1" or "0-1" is a single value (null
     *   when empty); any other VM keeps a list, also for one value. A scalar
     *   VM with more than one value keeps the list. A binary VR (OB, OW, UN,
     *   ...) always keeps the list, because its Value lists frames;
     * - a sequence with one item (and a VM of 1) is that item object, with a
     *   hidden [0] and length (see addAccessors); otherwise it is a list;
     * - PN values get their value accessors here, when the value is built;
     * - private elements group by reserved block under `${group}:${creator}`
     *   keys, with non-enumerable hex-tag aliases (see privateBlocks.js);
     * - each overlay group (60xx, xx even) is one item of `OverlaySequence`,
     *   with its group as `group` ("6000") and its attributes by keyword
     *   and non-enumerable hex-tag aliases (see overlaySequence.js).
     *
     * The result is a plain object: there is no Proxy. The 0.x shapes are in
     * the DicomMetaDictionary of @dcmjs-org/legacy.
     *
     * @param {Object} dataset - DICOM JSON Model dataset
     * @param {Object} [options]
     * @param {"ArrayBuffer"|"Uint8Array"} [options.binaryAs="ArrayBuffer"] -
     *   the type of each fragment or frame of a binary value
     */
    static naturalizeDataset(dataset, options = {}) {
        options = { ...options, binaryAs: checkBinaryAs(options.binaryAs) };
        const naturalDataset = { _vrMap: {} };
        const privateElements = [];
        const overlays = {};

        Object.keys(dataset).forEach(tag => {
            const data = dataset[tag];
            // an overlay element goes into the item of its group
            const target = overlayItem(overlays, tag) || naturalDataset;
            const punctuatedTag = DicomMetaDictionary.punctuateTag(tag);
            const entry = DicomMetaDictionary.dictionary[punctuatedTag];
            if (isPrivateTag(tag)) {
                privateElements.push({
                    tag,
                    vr: data.vr,
                    value: naturalizeElement(data, entry, options),
                    entry
                });
                return;
            }
            // no dictionary entry: the tag stays the key, and the VR goes
            // into _vrMap so denaturalizeDataset can rebuild it
            const naturalName = entry ? entry.name : tag.toUpperCase();
            recordVr(target._vrMap, naturalName, entry, data.vr);

            if (data.vr === "PN") {
                // one conversion, and the converting setter (NAT-U-VAL-5)
                setPersonName(
                    target,
                    naturalName,
                    data.Value ?? null,
                    valueLength(entry)
                );
                return;
            }
            target[naturalName] = naturalizeElement(data, entry, options);
        });

        placeOverlayItems(naturalDataset, overlays);
        placePrivateElements(
            naturalDataset,
            naturalDataset._vrMap,
            privateElements
        );
        return naturalDataset;
    }

    static denaturalizeValue(naturalValue) {
        let value = naturalValue;
        if (!Array.isArray(value)) {
            value = [value];
        } else {
            const thereIsUndefinedValues = naturalValue.some(
                item => item === undefined
            );
            if (thereIsUndefinedValues) {
                throw new Error(
                    "There are undefined values at the array naturalValue in DicomMetaDictionary.denaturalizeValue"
                );
            }
        }

        value = value.map(entry =>
            typeof entry === "number" || entry instanceof Number
                ? String(entry)
                : entry
        );

        return value;
    }

    /**
     * Converts a naturalized dataset to a DICOM JSON style dict. A DS
     * number is formatted to 16 characters or less (PS3.5 Table 6.2-1,
     * https://dicom.nema.org/medical/dicom/current/output/chtml/part05/sect_6.2.html).
     * Kept static to support previous calls to the class.
     */
    static denaturalizeDataset(
        dataset,
        nameMap = DicomMetaDictionary.nameMap,
        options = DEFAULT_DENATURALIZE_OPTIONS
    ) {
        const settings =
            options?.ignoreErrors === undefined
                ? { ...options, ...DEFAULT_DENATURALIZE_OPTIONS }
                : options;
        return DicomMetaDictionary._denaturalizeDataset(
            dataset,
            nameMap,
            settings,
            text => defaultEncoder.encode(text)
        );
    }

    static _denaturalizeDataset(dataset, nameMap, options, outerEncode) {
        var unnaturalDataset = {};
        // the overlay alias record is on the dataset, not on the view below
        const source = dataset;
        // reserved private blocks become a creator plus hex-tag elements
        const blockByTag = new Map();
        dataset = expandPrivateBlocks(dataset, blockByTag);
        const charset = explicitValue(
            dataset.SpecificCharacterSet ?? dataset["00080005"]
        );
        let encoder;
        const encode =
            charset == null
                ? outerEncode
                : text => {
                      encoder ??= createCharacterSetEncoder(charset, options);
                      return encoder.encode(text);
                  };
        const denaturalizeItem = item =>
            DicomMetaDictionary._denaturalizeDataset(
                item,
                nameMap,
                options,
                encode
            );
        Object.keys(dataset).forEach(naturalName => {
            if (isOverlayKey(naturalName)) {
                return; // denaturalizeOverlays below
            }
            // check if it's a sequence
            var name = naturalName;
            var entry = DicomMetaDictionary.entryForName(name, nameMap);
            if (!entry && isHexTag(name)) {
                const hexTag = name.toUpperCase();
                entry = registeredTagEntry(hexTag) ?? {
                    tag: DicomMetaDictionary.punctuateTag(hexTag),
                    vr: flatPrivateVr(dataset, hexTag)
                };
            }
            if (entry) {
                const naturalValue = dataset[naturalName];
                const dataValue = explicitValue(naturalValue);

                if (dataValue === undefined) {
                    // handle the case where it was deleted from the object but is in keys
                    return;
                }
                // process this one entry
                const vr =
                    dataset._vrMap?.[naturalName] ||
                    explicitVr(naturalValue) ||
                    entry.vr ||
                    inferVr(naturalValue);
                const tag = DicomMetaDictionary.unpunctuateTag(entry.tag);
                if (!vr) {
                    const block = blockByTag.get(tag);
                    const message = `No VR for ${tag}${
                        block ? ` in private block ${block}` : ""
                    }; add it to _vrMap`;
                    if (options?.ignoreErrors === false)
                        throw new Error(message);
                    if (tag.startsWith("0002")) {
                        log.warn(
                            `${message}; skipping file meta element because UN is not allowed there`
                        );
                        return;
                    }
                    log.warn(`${message}; writing UN`);
                    unnaturalDataset[tag] = {
                        vr: "UN",
                        Value: unknownValue(dataValue, encode)
                    };
                    return;
                }

                var dataItem = { vr };

                dataItem.Value = dataValue;

                if (dataValue !== null) {
                    if (dataItem.vr === "ox") {
                        log.error(
                            "No value representation given for",
                            naturalName
                        );
                    }

                    let vr = ValueRepresentation.createByTypeString(
                        dataItem.vr
                    );

                    if (dataItem.vr === "DS") {
                        // Fit numbers to 16 characters; String(number) is cut below
                        const formatDs = value =>
                            typeof value === "number" || value instanceof Number
                                ? vr.convertToString(Number(value))
                                : value;
                        dataItem.Value = Array.isArray(dataItem.Value)
                            ? dataItem.Value.map(formatDs)
                            : formatDs(dataItem.Value);
                    }

                    dataItem.Value = DicomMetaDictionary.denaturalizeValue(
                        dataItem.Value
                    );

                    if (dataItem.vr === "SQ") {
                        dataItem.Value = dataItem.Value.map(denaturalizeItem);
                    }

                    if (!vr.isBinary() && vr.maxLength) {
                        dataItem.Value = dataItem.Value.map(value => {
                            let maxLength = vr.maxLength;
                            if (vr.rangeMatchingMaxLength) {
                                maxLength = vr.rangeMatchingMaxLength;
                            }

                            if (value != null && value.length > maxLength) {
                                log.warn(
                                    `Truncating value ${value} of ${naturalName} because it is longer than ${maxLength}`
                                );
                                return value.slice(0, maxLength);
                            } else {
                                return value;
                            }
                        });
                    }

                    // PN gets its value accessors when the value is built
                    dataItem.Value = vr.addValueAccessors(dataItem.Value);
                }

                unnaturalDataset[tag] = dataItem;
            } else {
                const validMetaNames = ["_vrMap", "_meta"];
                if (validMetaNames.indexOf(name) == -1) {
                    if (options?.ignoreErrors === false) {
                        throw new Error(
                            `Unknown name in dataset: ${name}; use a DICOM tag and add its VR to _vrMap`
                        );
                    }
                    log.warn(
                        "Unknown name in dataset",
                        name,
                        ":",
                        dataset[name]
                    );
                }
            }
        });
        // After the flat attributes, so an item wins over a flat overlay keyword.
        denaturalizeOverlays(source, unnaturalDataset, denaturalizeItem);
        return unnaturalDataset;
    }

    /**
     * Generates a UID with the "2.25" root: the decimal encoding of a
     * freshly generated 128-bit RFC 4122 version 4 UUID, per PS3.5
     * Annex B.2 / ITU-T X.667. The integer part is at most 39 digits
     * (2^128 - 1), so the UID is at most 44 characters and never has a
     * leading zero.
     */
    static uid() {
        const bytes = new Uint8Array(16);
        const cryptoLib =
            typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
        if (cryptoLib && typeof cryptoLib.getRandomValues === "function") {
            cryptoLib.getRandomValues(bytes);
        } else {
            // Fallback for environments without Web Crypto (not
            // cryptographically strong, but preserves the UUID format).
            for (let index = 0; index < 16; index++) {
                bytes[index] = Math.floor(Math.random() * 256);
            }
        }
        bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
        bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
        let hex = "";
        for (let index = 0; index < 16; index++) {
            hex += bytes[index].toString(16).padStart(2, "0");
        }
        return "2.25." + BigInt("0x" + hex).toString();
    }

    // date and time in UTC
    static date() {
        let now = new Date();
        return now.toISOString().replace(/-/g, "").slice(0, 8);
    }

    static time() {
        let now = new Date();
        return now.toISOString().replace(/:/g, "").slice(11, 17);
    }

    static dateTime() {
        // "2017-07-07T16:09:18.079Z" -> "20170707160918.079"
        let now = new Date();
        return now.toISOString().replace(/[:\-TZ]/g, "");
    }

    static _generateNameMap() {
        DicomMetaDictionary.nameMap = {};
        const entries = getAllStandardTagEntries();
        for (let i = 0; i < entries.length; i++) {
            const e = entries[i];
            const dict = {
                tag: e.tag,
                vr: e.vr,
                vm: e.vm,
                name: e.name,
                version: "DICOM"
            };
            DicomMetaDictionary.nameMap[e.name] = dict;
        }
        Object.keys(DicomMetaDictionary.dictionary).forEach(tag => {
            const dict = DicomMetaDictionary.dictionary[tag];
            if (dict && dict.version !== "PrivateTag") {
                DicomMetaDictionary.nameMap[dict.name] = dict;
            }
        });
    }

    static _generateCustomNameMap(dictionary) {
        const nameMap = {};
        if (dictionary === DicomMetaDictionary.dictionary) {
            const entries = getAllStandardTagEntries();
            for (let i = 0; i < entries.length; i++) {
                const e = entries[i];
                nameMap[e.name] = {
                    tag: e.tag,
                    vr: e.vr,
                    vm: e.vm,
                    name: e.name,
                    version: "DICOM"
                };
            }
            Object.keys(dictionary).forEach(tag => {
                const dict = dictionary[tag];
                if (dict && dict.version !== "PrivateTag") {
                    nameMap[dict.name] = dict;
                }
            });
            return nameMap;
        }
        Object.keys(dictionary).forEach(tag => {
            var dict = dictionary[tag];
            if (dict && dict.version != "PrivateTag") {
                nameMap[dict.name] = dict;
            }
        });
        return nameMap;
    }

    /**
     * Registers each entry of `sopClassNamesByUID` (constants/sopClasses.js
     * `registerSopClass`), for 0.x code that edits that map directly. It
     * adds entries; `sopClassUIDsByName` stays the `SopClasses` object.
     */
    static _generateUIDMap() {
        const namesByUid = DicomMetaDictionary.sopClassNamesByUID;
        Object.keys(namesByUid).forEach(uid =>
            registerSopClass(namesByUid[uid], uid)
        );
    }

    // denaturalizes dataset using custom dictionary and nameMap
    denaturalizeDataset(dataset, options) {
        return DicomMetaDictionary.denaturalizeDataset(
            dataset,
            this.customNameMap,
            options
        );
    }
}

// The SOP class registry (constants/sopClasses.js); both are the registry's
// own objects, so registerSopClass shows in them.
DicomMetaDictionary.sopClassNamesByUID = sopClassNamesByUID;
DicomMetaDictionary.sopClassUIDsByName = SopClasses;

// Avoid loops in imports
ValueRepresentation.setDicomMetaDictionary(DicomMetaDictionary);

DicomMetaDictionary.dictionary = dictionary;

DicomMetaDictionary._generateNameMap();
setKeywordLookup(name => ownEntry(DicomMetaDictionary.nameMap, name));
