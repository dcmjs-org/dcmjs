import { isVrCode } from "./vrMap.js";
import { base64ToArrayBuffer } from "./base64.js";

const pnKeys = new Set(["Alphabetic", "Ideographic", "Phonetic"]);
const nonItemKeys = new Set(["vr", "Value", "InlineBinary", "BulkDataURI"]);

function isPlainObject(value) {
    if (!value || typeof value !== "object") return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function isPersonName(value) {
    if (!isPlainObject(value)) return false;
    const keys = Object.keys(value);
    return keys.length > 0 && keys.every(key => pnKeys.has(key));
}

/** Return the VR declared by a DICOM JSON element, if present. */
export function explicitVr(value) {
    return isPlainObject(value) && isVrCode(value.vr) ? value.vr : undefined;
}

/** Only infer VRs whose naturalized shape distinguishes them. */
export function inferVr(value) {
    const items = Array.isArray(value) ? value : [value];
    if (!items.length) return undefined;
    if (items.every(isPersonName)) return "PN";
    if (
        items.every(
            item =>
                isPlainObject(item) &&
                !isPersonName(item) &&
                !Object.keys(item).some(key => nonItemKeys.has(key))
        )
    ) {
        return "SQ";
    }
    return undefined;
}

/** Unwrap an explicit element or preserve its binary reference for writers. */
export function explicitValue(value) {
    if (!explicitVr(value)) return value;
    if (value.InlineBinary !== undefined) {
        return typeof value.InlineBinary === "string"
            ? base64ToArrayBuffer(value.InlineBinary)
            : value.InlineBinary;
    }
    if (value.BulkDataURI !== undefined) {
        return { BulkDataURI: value.BulkDataURI };
    }
    return value.Value ?? null;
}
