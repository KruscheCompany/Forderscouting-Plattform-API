"use strict";

const { validateDecision } = require("../vorpruefung-ticket/decision");

const REQUIRED_TEXTS = ["title", "startingCondition", "goals", "content", "valuesAndBenefits"];
const OPTIONAL_TEXTS = ["timeline", "uploadDescription"];
const MAX_TITLE = 200;
const MAX_TEXT = 20000;
// Titles and amounts are stored in varchar(255) columns.
const MAX_SHORT = 255;

const MAX_FILES = 10;
const MAX_FILE_SIZE = 10 * 1024 * 1024;

const IMAGE_TYPES = {
  jpg: ["image/jpeg"],
  jpeg: ["image/jpeg"],
  png: ["image/png"],
  webp: ["image/webp"],
};
const DOCUMENT_TYPES = {
  pdf: ["application/pdf"],
  doc: ["application/msword"],
  docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  xls: ["application/vnd.ms-excel"],
  xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  odt: ["application/vnd.oasis.opendocument.text"],
  ods: ["application/vnd.oasis.opendocument.spreadsheet"],
};
const FILE_FIELDS = { "files.media": IMAGE_TYPES, "files.files": DOCUMENT_TYPES };

const STATUSES = ["open", "accepted", "rejected", "meeting"];
const DECISIONS = { positiv: "accepted", negativ: "rejected", ruecksprache: "meeting" };

class InputError extends Error {}
const refuse = (key) => {
  throw new InputError(key);
};
const orError = (parse) => {
  try {
    return parse();
  } catch (error) {
    if (error instanceof InputError) return { error: error.message };
    throw error;
  }
};

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isMissing = (value) => value === undefined || value === null;

function textOf(value, max = MAX_TEXT) {
  if (isMissing(value)) return "";
  if (typeof value !== "string") refuse("invalidRequestData");
  const text = value.trim();
  if (text.length > max) refuse("guestIdeaTooLong");
  return text;
}

function dataOf(body) {
  let data = body?.data;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch (error) {
      refuse("invalidRequestData");
    }
  }
  return isObject(data) ? data : refuse("invalidRequestData");
}

// The version of the idea the edit form was opened with.
const parseEditedVersion = (body) =>
  orError(() => {
    const { contentVersion } = dataOf(body);
    if (!Number.isInteger(contentVersion)) refuse("invalidRequestData");
    return { contentVersion };
  });

function listOf(value) {
  if (isMissing(value)) return [];
  if (!Array.isArray(value) || !value.every(isObject)) refuse("invalidRequestData");
  return value;
}

function financialPlanOf(plan) {
  if (isMissing(plan)) return null;
  if (!isObject(plan)) refuse("invalidRequestData");
  return {
    description: textOf(plan.description),
    costAndFinance: listOf(plan.costAndFinance).map(({ title, value }) => ({
      title: textOf(title, MAX_SHORT),
      value: textOf(typeof value === "number" ? String(value) : value, MAX_SHORT),
    })),
  };
}

function linkOf({ title, link }) {
  const url = textOf(link);
  // Only web addresses: a javascript: link would run in the leader's session.
  if (!/^https?:\/\/\S+$/i.test(url)) refuse("guestIdeaInvalidLink");
  return { title: textOf(title), link: url };
}

const parseIdea = (body) =>
  orError(() => {
    const source = dataOf(body);
    const required = REQUIRED_TEXTS.map((field) => [field, textOf(source[field], field === "title" ? MAX_TITLE : MAX_TEXT)]);
    if (required.some(([, text]) => !text)) refuse("guestIdeaRequiredFields");
    return {
      data: {
        ...Object.fromEntries(required),
        ...Object.fromEntries(OPTIONAL_TEXTS.map((field) => [field, textOf(source[field]) || null])),
        financialPlan: financialPlanOf(source.financialPlan),
        links: listOf(source.links).map(linkOf),
      },
    };
  });

const idsOf = (value) =>
  (Array.isArray(value) ? value : []).map(Number).filter((id) => Number.isInteger(id) && id > 0);

const parseKeepIds = (body) => {
  const { keepMedia, keepFiles } = dataOf(body);
  return { media: idsOf(keepMedia), files: idsOf(keepFiles) };
};

function checkFile(file, types) {
  const extension = /\.([a-z0-9]+)$/i.exec(file.name || "")?.[1].toLowerCase();
  // /uploads serves a file by its extension, so the reported type is not enough.
  if (!types[extension]?.includes(file.type)) refuse("guestIdeaFileType");
  if (file.size > MAX_FILE_SIZE) refuse("guestIdeaFileTooLarge");
}

const checkFiles = (requestFiles, keptCount) =>
  orError(() => {
    const given = requestFiles || {};
    if (Object.keys(given).some((field) => !FILE_FIELDS[field])) refuse("invalidRequestData");
    const [media, files] = Object.entries(FILE_FIELDS).map(([field, types]) => {
      const list = [given[field] ?? []].flat();
      list.forEach((file) => checkFile(file, types));
      return list;
    });
    if (keptCount + media.length + files.length > MAX_FILES) refuse("guestIdeaTooManyFiles");
    return { media, files };
  });

const parseDecision = (body, { hasPhone }) =>
  orError(() => {
    const contentVersion = body?.contentVersion;
    if (!Number.isInteger(contentVersion)) refuse("invalidRequestData");
    if (!STATUSES.includes(body.currentStatus)) refuse("invalidRequestData");
    const responseText = textOf(body.responseText);
    const { data, error } = validateDecision({ ...body, responseText });
    if (error) refuse("guestIdeaDecisionIncomplete");
    const isMeeting = data.status === "ruecksprache";
    if (isMeeting && data.wantsPhoneCall && !hasPhone) refuse("guestIdeaNoPhone");
    if (isMeeting && !data.suggestedDates.every((date) => typeof date === "string")) refuse("guestIdeaDecisionIncomplete");
    if (isMeeting && data.suggestedDates.some((date) => Date.parse(date) < Date.now())) refuse("guestIdeaDatePast");
    return {
      data: {
        decision: DECISIONS[data.status],
        text: responseText,
        wantsPhoneCall: isMeeting && data.wantsPhoneCall,
        wantsOnsiteMeeting: isMeeting && data.wantsOnsiteMeeting,
        suggestedDates: isMeeting ? data.suggestedDates.map((date) => new Date(date).toISOString()) : null,
        contentVersion,
        currentStatus: body.currentStatus,
      },
    };
  });

const parseReply = (body) =>
  orError(() => {
    const text = typeof body?.text === "string" ? textOf(body.text) : "";
    return text ? { text } : refuse("guestIdeaReplyRequired");
  });

module.exports = { parseEditedVersion, parseIdea, parseKeepIds, checkFiles, parseDecision, parseReply };
