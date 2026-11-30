import pako from "pako";
import SplitDataView from "./SplitDataView";
import { toFloat } from "./utilities/toFloat";
import { toInt } from "./utilities/toInt";
import { log } from "./log.js";

const legacyWarned = new Set();

/** Warns once per class that a positional (0.x) constructor form was used. */
function warnLegacyConstructor(className, newForm) {
    if (!legacyWarned.has(className)) {
        legacyWarned.add(className);
        log.warn(
            `${className}: the positional constructor arguments are deprecated; use ${newForm}`
        );
    }
}

export class BufferStream {
    offset = 0;
    startOffset = 0;
    isLittleEndian = true;
    size = 0;
    view = new SplitDataView();
    /** The available listeners are those waiting for a query response */
    availableListeners = [];

    /** Producers throttled until the consumer consumes or shows new demand */
    relayListeners = [];

    /** Indicates if this buffer stream is complete/has finished being created */
    isComplete = false;

    /** A flag to set to indicate to clear buffers as they get consumed */
    clearBuffers = false;

    encoder = new TextEncoder("utf-8");

    /** @param {{littleEndian?: boolean, defaultSize?: number, clearBuffers?: boolean}} [options] */
    constructor(options = null) {
        this.isLittleEndian = options?.littleEndian ?? this.isLittleEndian;
        this.view.defaultSize = options?.defaultSize ?? this.view.defaultSize;
        this.clearBuffers = options?.clearBuffers || false;
    }

    /**
     * Mark this stream as having finished being written or read from
     */
    setComplete(value = true) {
        this.isComplete = value;
        this.notifyAvailableListeners();
        this.notifyRelayListeners();
    }

    /**
     * Indicates if the value length is currently available in the already
     * read/defined portion of the stream.
     *
     * By default this will test if the buffer is complete as well,
     * but this can be changed with orComplete=false.
     */
    isAvailable(length, orComplete = true) {
        return (
            this.offset + length <= this.endOffset ||
            (orComplete && this.isComplete)
        );
    }

    /**
     * Ensures that the specified number of bytes are available OR that it is
     * EOF.  By default waits for at least 1k to be available.
     */
    ensureAvailable(bytes = 1024) {
        if (!this.isAvailable(bytes)) {
            return new Promise(resolve => {
                const recheckAvailable = () => {
                    if (this.isAvailable(bytes)) {
                        resolve(true);
                        return;
                    }
                    this.availableListeners.push(recheckAvailable);
                    // Demand appeared — wake any throttled producer so a
                    // starved consumer can never deadlock against it.
                    this.notifyRelayListeners();
                };
                recheckAvailable();
            });
        }
        return true;
    }

    /** True when a consumer is blocked waiting for more bytes. */
    hasPendingDemand() {
        return this.availableListeners.length > 0;
    }

    /** Resolves on the next consumer activity (consume or new demand). */
    awaitConsumerActivity() {
        return new Promise(resolve => this.relayListeners.push(resolve));
    }

    notifyRelayListeners() {
        const existingListeners = [...this.relayListeners];
        this.relayListeners.splice(0, this.relayListeners.length);
        existingListeners.forEach(listener => listener());
    }

    setEndian(isLittle) {
        this.isLittleEndian = isLittle;
    }

    slice(start = this.startOffset, end = this.endOffset) {
        return this.view.slice(start, end);
    }

    /**
     * @deprecated Gets the entire buffer at once.  Suggest using the
     *     view instead, and writing an iterator over the parts to finish
     *     writing it.
     */
    getBuffer(start = 0, end = this.size) {
        if (this.noCopy) {
            return new Uint8Array(this.slice(start, end));
        }

        return this.slice(start, end);
    }

    get buffer() {
        // console.warn("Deprecated buffer get");
        return this.getBuffer();
    }

    get available() {
        return this.endOffset - this.offset;
    }

    writeUint8(value) {
        this.checkSize(1);
        this.view.setUint8(this.offset, toInt(value));
        return this.increment(1);
    }

    writeUint8Repeat(value, count) {
        const v = toInt(value);
        this.checkSize(count);
        for (let i = 0; i < count; i++) {
            this.view.setUint8(this.offset + i, v);
        }
        return this.increment(count);
    }

    writeInt8(value) {
        this.checkSize(1);
        this.view.setInt8(this.offset, toInt(value));
        return this.increment(1);
    }

    writeUint16(value) {
        this.checkSize(2);
        this.view.setUint16(this.offset, toInt(value), this.isLittleEndian);
        return this.increment(2);
    }

    writeTwoUint16s(value) {
        this.checkSize(4);
        const first = value >> 16;
        const second = value & 0xffff;
        this.view.setUint16(this.offset, toInt(first), this.isLittleEndian);
        this.view.setUint16(
            this.offset + 2,
            toInt(second),
            this.isLittleEndian
        );
        return this.increment(4);
    }

    writeInt16(value) {
        this.checkSize(2);
        this.view.setInt16(this.offset, toInt(value), this.isLittleEndian);
        return this.increment(2);
    }

    writeUint32(value) {
        this.checkSize(4);
        this.view.setUint32(this.offset, toInt(value), this.isLittleEndian);
        return this.increment(4);
    }

    writeInt32(value) {
        this.checkSize(4);
        this.view.setInt32(this.offset, toInt(value), this.isLittleEndian);
        return this.increment(4);
    }

    writeBigUint64(value) {
        this.checkSize(8);
        this.view.setBigUint64(this.offset, value, this.isLittleEndian);
        return this.increment(8);
    }

    writeBigInt64(value) {
        this.checkSize(8);
        this.view.setBigInt64(this.offset, value, this.isLittleEndian);
        return this.increment(8);
    }

    writeFloat(value) {
        this.checkSize(4);
        this.view.setFloat32(this.offset, toFloat(value), this.isLittleEndian);
        return this.increment(4);
    }

    writeDouble(value) {
        this.checkSize(8);
        this.view.setFloat64(this.offset, toFloat(value), this.isLittleEndian);
        return this.increment(8);
    }

    writeUTF8String(value) {
        // an empty (null) value is empty text, as in writeAsciiString; a
        // number in a text VR is written as its text
        const encodedString = this.encoder.encode(String(value ?? ""));
        this.checkSize(encodedString.byteLength);
        this.view.writeBuffer(encodedString, this.offset);
        return this.increment(encodedString.byteLength);
    }

    writeAsciiString(value) {
        value = value || "";
        var len = value.length;
        this.checkSize(len);
        var startOffset = this.offset;
        for (let i = 0; i < len; i++) {
            const charCode = value.charCodeAt(i);
            this.view.setUint8(startOffset + i, charCode);
        }
        return this.increment(len);
    }

    /**
     * Appends raw, already-encoded bytes (e.g. a deflated body) at the
     * current write position and returns the number of bytes written.
     */
    writeRawBytes(bytes) {
        const length = bytes.byteLength;
        if (length === 0) {
            return 0;
        }
        this.checkSize(length);
        this.view.writeBuffer(bytes, this.offset);
        return this.increment(length);
    }

    readBigUint64() {
        var val = this.view.getBigUint64(this.offset, this.isLittleEndian);
        this.increment(8);
        return val;
    }

    readBigInt64() {
        var val = this.view.getBigInt64(this.offset, this.isLittleEndian);
        this.increment(8);
        return val;
    }

    readUint32() {
        var val = this.view.getUint32(this.offset, this.isLittleEndian);
        this.increment(4);
        return val;
    }

    readUint16() {
        var val = this.view.getUint16(this.offset, this.isLittleEndian);
        this.increment(2);
        return val;
    }

    readUint8() {
        var val = this.view.getUint8(this.offset);
        this.increment(1);
        return val;
    }

    peekUint8(offset) {
        return this.view.getUint8(this.offset + offset);
    }

    /**
     * Reads `length` bytes and moves the offset past them.
     * @throws {RangeError} when `length` is not a non-negative safe integer;
     *     the offset does not change.
     * @throws {Error} when fewer than `length` bytes are available.
     */
    readUint8Array(length) {
        if (!Number.isSafeInteger(length) || length < 0) {
            throw new RangeError(
                "Byte length must be a non-negative safe integer"
            );
        }
        if (this.offset + length > this.endOffset) {
            throw new Error(
                `Stream has insufficient data: requested ${length} bytes at offset ${
                    this.offset
                }, but only ${
                    this.endOffset - this.offset
                } bytes available (endOffset ${this.endOffset})`
            );
        }
        const arr = new Uint8Array(
            this.view.slice(this.offset, this.offset + length)
        );
        this.increment(length);
        return arr;
    }

    readArrayBuffer(length) {
        return this.readUint8Array(length).buffer;
    }

    readUint16Array(length) {
        const words = Math.floor(length / 2),
            arr = new Uint16Array(words);
        for (let i = 0; i < words; i++) {
            arr[i] = this.view.getUint16(this.offset, this.isLittleEndian);
            this.offset += 2;
        }
        return arr;
    }

    readInt8() {
        var val = this.view.getInt8(this.offset, this.isLittleEndian);
        this.increment(1);
        return val;
    }

    readInt16() {
        var val = this.view.getInt16(this.offset, this.isLittleEndian);
        this.increment(2);
        return val;
    }

    readInt32() {
        var val = this.view.getInt32(this.offset, this.isLittleEndian);
        this.increment(4);
        return val;
    }

    readFloat() {
        var val = this.view.getFloat32(this.offset, this.isLittleEndian);
        this.increment(4);
        return val;
    }

    readDouble() {
        var val = this.view.getFloat64(this.offset, this.isLittleEndian);
        this.increment(8);
        return val;
    }

    readAsciiString(length) {
        var result = "";
        var start = this.offset;
        var end = this.offset + length;
        if (end >= this.view.byteLength) {
            end = this.view.byteLength;
        }
        for (let i = start; i < end; ++i) {
            result += String.fromCharCode(this.view.getUint8(i));
        }
        this.increment(end - start);
        return result;
    }

    readVR() {
        var vr =
            String.fromCharCode(this.view.getUint8(this.offset)) +
            String.fromCharCode(this.view.getUint8(this.offset + 1));
        this.increment(2);
        return vr;
    }

    readEncodedString(length) {
        if (this.offset + length >= this.view.byteLength) {
            length = this.view.byteLength - this.offset;
        }
        const view = new DataView(
            this.slice(this.offset, this.offset + length)
        );
        const result = this.decoder.decode(view);
        this.increment(length);
        return result;
    }

    readHex(length) {
        var hexString = "";
        for (var i = 0; i < length; i++) {
            hexString += this.readUint8().toString(16);
        }
        return hexString;
    }

    checkSize(step) {
        this.view.checkSize(this.offset + step);
    }

    /**
     * Concatenates the stream, starting from the startOffset (to allow concat
     * on an existing output from the beginning)
     */
    concat(stream) {
        const length = stream.size - stream.startOffset;
        this.view.checkSize(this.size + length);
        this.view.writeBuffer(
            new Uint8Array(stream.slice(stream.startOffset, stream.size)),
            this.offset
        );
        this.offset += length;
        this.size = this.offset;
        this.endOffset = this.size;
        return this.view.availableSize;
    }

    increment(step) {
        this.offset += step;
        if (this.offset > this.size) {
            this.size = this.offset;
        }
        return step;
    }

    /**
     * Reads from an async stream delivering to addBuffer. Each chunk is
     * copied, also a plain ArrayBuffer, so the producer may reuse it.
     */
    async fromAsyncStream(stream) {
        for await (const chunk of stream) {
            this.addBuffer(chunk, { transfer: false });
        }
        this.setComplete();
    }

    /**
     * Adds the buffer to the end of the current buffers list,
     * updating the size etc.
     *
     * A typed array or DataView (for example a Node.js Buffer) adds only
     * the bytes of the view, and not the full underlying ArrayBuffer.
     *
     * @param {*} buffer an ArrayBuffer, or a typed array or DataView
     * @param {*} options.start byte offset for the start of the new buffer
     *     to use, relative to the start of the view, clamped to the view
     * @param {*} options.end byte offset for the end of the buffer to use,
     *     relative to the start of the view, clamped to the view
     * @param {*} options.transfer keeps a reference to the ArrayBuffer
     *     instead of a copy, and the caller must not change the buffer
     *     afterwards. It does not detach the buffer. It applies only when
     *     the range covers the whole ArrayBuffer, so a partial view or range
     *     is always copied. The default is true for an ArrayBuffer, and
     *     false for a view. Set it to false to force a copy.
     */
    addBuffer(buffer, options = null) {
        if (!buffer) {
            // Silently ignore null buffers.
            return;
        }
        this.view.addBuffer(buffer, options);
        this.size = this.view.size;
        this.endOffset = this.size;
        this.notifyAvailableListeners();
        return this.size;
    }

    notifyAvailableListeners() {
        const existingListeners = [...this.availableListeners];
        this.availableListeners.splice(0, this.availableListeners.length);
        existingListeners.forEach(listener => listener());
    }

    /**
     * Consumes the data up to the given offset.
     * This will clear the references to the data buffers, and will
     * cause resets etc to fail.
     * The default offset is the current position, so everything already read.
     */
    consume(offset = this.offset) {
        if (!this.clearBuffers) {
            return;
        }
        this.view.consume(offset);
        this.notifyRelayListeners();
    }

    /**
     * Returns true if the stream has data in the given range.
     */
    hasData(start, end = start + 1) {
        return this.view.hasData(start, end);
    }

    /**
     * Returns a read stream over the next `length` bytes and moves past them.
     * The new stream decodes text with this stream's decoder, so sequence items
     * use the dataset's SpecificCharacterSet (PS3.5 7.5.3).
     */
    more(length) {
        if (this.offset + length > this.endOffset) {
            throw new Error("Request more than currently allocated buffer");
        }

        // Optimize the more implementation to choose between a slice and
        // a sub-string reference to the original set of views.
        // const newBuf = new ReadBufferStream(this.buffer, {
        //   start: this.offset,
        //   stop: this.offset + length
        // });
        const newBuf = new ReadBufferStream(
            this.slice(this.offset, this.offset + length),
            { decoder: this.decoder }
        );
        this.increment(length);
        newBuf.setComplete();

        return newBuf;
    }

    reset() {
        this.offset = 0;
        return this;
    }

    end() {
        return this.isComplete && this.offset >= this.end;
    }

    toEnd() {
        this.offset = this.view.byteLength;
    }

    /**
     * Reports on the amount of memory held by the buffers in the view.
     * @returns {Object} An object containing:
     *   - bufferCount: Number of buffers still held (not null)
     *   - totalSize: Total logical span of all buffers in bytes (each
     *     buffer counts its own view span, not its backing ArrayBuffer)
     *   - consumeOffset: The current consume offset
     *   - buffersBeforeOffset: Number of buffers before the consume offset
     */
    getBufferMemoryInfo() {
        return this.view.getBufferMemoryInfo(this.offset);
    }
}

/**
 * A read stream over an ArrayBuffer, a typed array or Node Buffer, or a
 * range of another BufferStream.
 *
 * A typed array or Node Buffer is a view into a backing ArrayBuffer that
 * Node often pools and shares. The stream adopts exactly the viewed byte
 * range, at logical offset 0. If the stream adopted buffer.buffer whole, it
 * would alias the other data in the pool. The Node-only Buffer.offset
 * property (its byteOffset) does not set the read offset.
 *
 * The 0.x form `(buffer, littleEndian, options)` still works, as in 0.x,
 * with a one-time warning.
 */
export class ReadBufferStream extends BufferStream {
    /**
     * @param {ArrayBuffer|ArrayBufferView|BufferStream|null} buffer
     * @param {{littleEndian?: boolean, start?: number, stop?: number, noCopy?: boolean, clearBuffers?: boolean, decoder?: TextDecoder}} [options]
     *   `decoder` decodes text; the default is latin1.
     */
    constructor(buffer, options, legacyOptions) {
        // any explicit non-object 2nd argument is the 0.x byte order
        if (
            arguments.length >= 2 &&
            (options === null || typeof options !== "object")
        ) {
            warnLegacyConstructor(
                "ReadBufferStream",
                "new ReadBufferStream(buffer, { littleEndian, start, stop, noCopy, clearBuffers })"
            );
            options = { ...legacyOptions, littleEndian: !!options };
        }
        options = options ?? {};
        const {
            littleEndian = true,
            start,
            stop,
            noCopy = false,
            clearBuffers = false,
            decoder,
            ...rest
        } = options;
        super({ ...rest, littleEndian, clearBuffers });
        this.noCopy = noCopy;
        // a stream over part of a dataset gets the dataset's decoder
        this.decoder = decoder ?? new TextDecoder("latin1");

        if (buffer instanceof BufferStream) {
            this.view.from(buffer.view, options);
            this.isComplete = true;
        } else if (buffer) {
            // a view adds only its viewed byte range (SplitDataView.addBuffer)
            this.view.addBuffer(buffer);
            this.isComplete = true;
        }
        // a source BufferStream's offset is the sub-stream start; a Node
        // Buffer's own `offset` property is ignored (see class doc comment)
        this.offset =
            start ?? (buffer instanceof BufferStream ? buffer.offset : 0);
        this.size = stop || buffer?.size || buffer?.byteLength || 0;

        this.startOffset = this.offset;
        this.endOffset = this.size;
    }

    setDecoder(decoder) {
        this.decoder = decoder;
    }

    reset() {
        this.offset = this.startOffset;
        return this;
    }

    end() {
        return this.isComplete && this.offset >= this.endOffset;
    }

    toEnd() {
        this.offset = this.endOffset;
    }

    writeUint8(value) {
        throw new Error(value, "writeUint8 not implemented");
    }

    writeUint8Repeat(value, count) {
        throw new Error(
            `writeUint8Repeat not implemented (value: ${value}, count: ${count})`
        );
    }

    writeInt8(value) {
        throw new Error(value, "writeInt8 not implemented");
    }

    writeUint16(value) {
        throw new Error(value, "writeUint16 not implemented");
    }

    writeTwoUint16s(value) {
        throw new Error(value, "writeTwoUint16s not implemented");
    }

    writeInt16(value) {
        throw new Error(value, "writeInt16 not implemented");
    }

    writeUint32(value) {
        throw new Error(value, "writeUint32 not implemented");
    }

    writeInt32(value) {
        throw new Error(value, "writeInt32 not implemented");
    }

    writeFloat(value) {
        throw new Error(value, "writeFloat not implemented");
    }

    writeDouble(value) {
        throw new Error(value, "writeDouble not implemented");
    }

    writeAsciiString(value) {
        throw new Error(value, "writeAsciiString not implemented");
    }

    writeUTF8String(value) {
        throw new Error(value, "writeUTF8String not implemented");
    }

    writeRawBytes(bytes) {
        throw new Error(bytes, "writeRawBytes not implemented");
    }

    checkSize(step) {
        throw new Error(step, "checkSize not implemented");
    }

    concat(stream) {
        throw new Error(stream, "concat not implemented");
    }
}

export class DeflatedReadBufferStream extends ReadBufferStream {
    constructor(stream, options) {
        const inflatedBuffer = pako.inflateRaw(
            stream.getBuffer(stream.offset, stream.size)
        );
        super(inflatedBuffer.buffer, options ?? {});
    }
}

/**
 * A growable write stream. The 0.x form `(defaultSize, littleEndian)` still
 * works, as in 0.x, with a one-time warning.
 */
export class WriteBufferStream extends BufferStream {
    /** @param {{defaultSize?: number, littleEndian?: boolean}} [options] */
    constructor(options, legacyLittleEndian) {
        // any explicit non-object argument is the 0.x size hint
        if (
            arguments.length >= 1 &&
            (options === null || typeof options !== "object")
        ) {
            warnLegacyConstructor(
                "WriteBufferStream",
                "new WriteBufferStream({ defaultSize, littleEndian })"
            );
            options = {
                defaultSize: options ?? undefined,
                littleEndian: !!legacyLittleEndian
            };
        }
        const { defaultSize, littleEndian = true } = options ?? {};
        super({ defaultSize, littleEndian });
        this.size = 0;
    }
}
