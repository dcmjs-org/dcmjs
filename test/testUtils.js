import fs from "fs";
import os from "os";
import path from "path";
import followRedirects from "follow-redirects";
import AdmZip from "adm-zip";
import { validationLog } from "./../src/log.js";

const { https } = followRedirects;

// Don't show validation errors, as those are normally tested
validationLog.setLevel(5);

// A name next to `finalPath` that no other jest worker or download uses.
function temporaryPathFor(finalPath) {
    const unique = `${process.pid}-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2)}`;
    return `${finalPath}.${unique}.part`;
}

function downloadOnce(url, filePath) {
    return new Promise((resolve, reject) => {
        https
            .get(url, response => {
                if (response.statusCode !== 200) {
                    // Do not save an error page as if it were the test data
                    response.resume();
                    reject(
                        new Error(
                            `Download of ${url} failed with HTTP status ${response.statusCode}`
                        )
                    );
                    return;
                }
                const fileStream = fs.createWriteStream(filePath);
                response.on("error", reject);
                fileStream.on("error", reject);
                fileStream.on("finish", () => resolve(filePath));
                response.pipe(fileStream);
            })
            .on("error", reject);
    });
}

const DOWNLOAD_ATTEMPTS = 3;

// Downloads `url` to `filePath`. The data goes to a temporary file first and
// is renamed into place only when the download is complete, so `filePath`
// either does not exist or holds the whole file. Jest runs test files in
// parallel workers that share this directory; without the rename, one worker
// could see the file another worker was still writing and read half of it.
async function downloadToFile(url, filePath) {
    let lastError;
    for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
        const temporaryPath = temporaryPathFor(filePath);
        try {
            await downloadOnce(url, temporaryPath);
            fs.renameSync(temporaryPath, filePath);
            return filePath;
        } catch (error) {
            lastError = error;
            fs.rmSync(temporaryPath, { force: true });
        }
    }
    throw lastError;
}

function unzip(zipFilePath, targetPath) {
    return new Promise((resolve, reject) => {
        try {
            // reading archives
            var zip = new AdmZip(zipFilePath);
            // extracts everything
            zip.extractAllTo(targetPath, true);
            resolve();
        } catch (e) {
            reject(e);
        }
    });

    // This code is broken in Node 18+, creating garbage output
    // return new Promise(resolve => {
    //       fs.createReadStream(zipFilePath).pipe(
    //           unzipper.Extract({ path: targetPath }).on("close", resolve)
    //       );
    //   });
}

function ensureTestDataDir() {
    var targetPath = path.join(os.tmpdir(), "dcmjs-test");
    // recursive:true is idempotent, so parallel jest workers cannot race
    // each other into an EEXIST between an exists check and the mkdir.
    fs.mkdirSync(targetPath, { recursive: true });
    return targetPath;
}

async function getZippedTestDataset(url, filename, unpackDirectory) {
    const dir = ensureTestDataDir();
    const targetPath = path.join(dir, filename);
    const unpackPath = path.join(dir, unpackDirectory);
    if (!fs.existsSync(unpackPath)) {
        await downloadToFile(url, targetPath);
        // Unpack to a temporary directory and rename it into place, so
        // `unpackPath` never exists with only some of its files in it
        const temporaryPath = temporaryPathFor(unpackPath);
        await unzip(targetPath, temporaryPath);
        try {
            fs.renameSync(temporaryPath, unpackPath);
        } catch (error) {
            // Another worker unpacked the same archive first: use its copy
            fs.rmSync(temporaryPath, { recursive: true, force: true });
            if (!fs.existsSync(unpackPath)) {
                throw error;
            }
        }
    }
    return unpackPath;
}

/**
 * Stores the required downloads to prevent async reading before download completed.
 */
const asyncDownloadMap = new Map();

async function getTestDataset(url, filename) {
    const dir = ensureTestDataDir();
    const targetPath = path.join(dir, filename);
    let filePromise = asyncDownloadMap.get(targetPath);
    if (!filePromise && !fs.existsSync(targetPath)) {
        filePromise = downloadToFile(url, targetPath);
        asyncDownloadMap.set(targetPath, filePromise);
    }
    // This returns immediately if filePromise is undefined - eg if the file already downloaded.
    await filePromise;
    return targetPath;
}

// Reads a file into a standalone ArrayBuffer. Node may return small files
// inside a larger shared memory pool, so taking `.buffer` directly can hand
// back the pool (with the file at a nonzero offset) instead of the file.
function readFileAsArrayBuffer(filePath) {
    const buffer = fs.readFileSync(filePath);
    return buffer.buffer.slice(
        buffer.byteOffset,
        buffer.byteOffset + buffer.byteLength
    );
}

export { getTestDataset, getZippedTestDataset, readFileAsArrayBuffer };
