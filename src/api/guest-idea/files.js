"use strict";

const fs = require("fs");
const path = require("path");

const UPLOADS_DIR = path.join(__dirname, "../../../public/uploads");

const uploadService = (strapi) => strapi.plugin("upload").service("upload");

async function removeFiles(strapi, files) {
  for (const file of files) {
    await uploadService(strapi).remove(file);
    // getFileAsPDF keeps its converted copy next to the original.
    if (file.hash) await fs.promises.rm(path.join(UPLOADS_DIR, `${file.hash}.pdf`), { force: true });
  }
}

/**
 * Uploads before the idea is saved: Strapi notices a broken image only while
 * uploading, and attaching files afterwards would leave half an idea behind.
 */
async function storeFiles(strapi, { media, files }) {
  const stored = { media: [], files: [] };
  try {
    for (const [field, list] of Object.entries({ media, files })) {
      for (const file of list) {
        const [uploaded] = await uploadService(strapi).upload({ data: { fileInfo: {} }, files: file });
        stored[field].push(uploaded);
      }
    }
  } catch (error) {
    strapi.log.error(error);
    await removeFiles(strapi, [...stored.media, ...stored.files]);
    return { error: "guestIdeaUploadFailed" };
  }
  return { stored };
}

// Strapi removes temporary files only for a form field named exactly "files".
async function removeTemporaryFiles(strapi, requestFiles) {
  const paths = Object.values(requestFiles || {}).flat().map((file) => file?.path).filter(Boolean);
  try {
    await Promise.all(paths.map((file) => fs.promises.rm(file, { force: true })));
  } catch (error) {
    strapi.log.error(error);
  }
}

module.exports = { storeFiles, removeFiles, removeTemporaryFiles };
