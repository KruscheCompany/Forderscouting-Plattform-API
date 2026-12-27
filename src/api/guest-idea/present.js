"use strict";

const { isAdmin, isGuest } = require("../../utils/roles");

const pick = (record, fields) => Object.fromEntries(fields.map((field) => [field, record[field] ?? null]));

const CONTENT_FIELDS = [
  "startingCondition",
  "goals",
  "content",
  "valuesAndBenefits",
  "timeline",
  "uploadDescription",
  "financialPlan",
  "contentVersion",
];
const FILE_FIELDS = ["id", "name", "url", "ext", "size"];
const MESSAGE_FIELDS = [
  "id",
  "kind",
  "decision",
  "text",
  "wantsPhoneCall",
  "wantsOnsiteMeeting",
  "suggestedDates",
  "fromGuest",
  "authorName",
  "createdAt",
];

const presentFiles = (files) => (files || []).map((file) => pick(file, FILE_FIELDS));

function guestStateOf({ owner }) {
  if (!owner) return "deleted";
  return isGuest(owner) ? "active" : "roleChanged";
}

function contactOf(idea) {
  if (guestStateOf(idea) !== "active") return null;
  return { email: idea.owner.email ?? null, phone: idea.owner.user_detail?.phone?.trim() || null };
}

function isUnreadFor(idea, viewer) {
  if (isAdmin(viewer)) return false;
  return Boolean(isGuest(viewer) ? idea.unreadForGuest : idea.unreadForMunicipality);
}

const MAX_EXCERPT = 300;

function shorten(value) {
  const text = (value || "").replace(/\s+/g, " ").trim();
  if (text.length <= MAX_EXCERPT) return text;
  const cut = text.slice(0, MAX_EXCERPT + 1);
  const end = cut.lastIndexOf(" ");
  return `${cut.slice(0, end > 0 ? end : MAX_EXCERPT)}…`;
}

function previewImageOf({ media }) {
  const [image] = media || [];
  return image ? { ...pick(image, ["id", "name"]), url: image.formats?.small?.url || image.url } : null;
}

// `messages` are oldest first.
function reopenedBy(messages) {
  let decision = null;
  let reopened = null;
  messages.forEach((message) => {
    if (message.kind === "decision") {
      decision = message.decision;
      reopened = null;
    } else if (message.kind === "edited" && decision) {
      reopened = { decision, at: message.createdAt };
    }
  });
  return reopened;
}

const NOTICE_FIELDS = ["kind", "decision", "wantsPhoneCall", "wantsOnsiteMeeting", "suggestedDates", "createdAt"];
const presentNotice = (message) => (message ? { ...pick(message, NOTICE_FIELDS), text: shorten(message.text) } : null);

// The current answer, and the newest unread message of the municipality. `messages` are oldest first.
function guestNoticesOf(idea, messages) {
  const received = messages.filter(({ fromGuest }) => !fromGuest);
  const decisions = received.filter(({ kind }) => kind === "decision");
  return {
    answer: idea.status === "open" ? null : presentNotice(decisions[decisions.length - 1]),
    news: idea.unreadForGuest ? presentNotice(received[received.length - 1]) : null,
  };
}

const presentSummary = (idea, viewer) => ({
  ...pick(idea, ["id", "title", "status", "ownerName", "createdAt", "lastActivityAt"]),
  unread: isUnreadFor(idea, viewer),
  location: idea.location ? pick(idea.location, ["id", "title"]) : null,
});

const presentListItem = (idea, viewer, messages = []) => ({
  ...presentSummary(idea, viewer),
  excerpt: shorten(idea.startingCondition),
  image: previewImageOf(idea),
  ...(isGuest(viewer)
    ? guestNoticesOf(idea, messages)
    : { reopened: idea.status === "open" ? reopenedBy(messages) : null }),
});

// Built field by field: owner and authors carry private data that must not leave the API.
const presentIdea = (idea, messages, viewer) => ({
  ...presentSummary(idea, viewer),
  ...pick(idea, CONTENT_FIELDS),
  links: idea.links || [],
  media: presentFiles(idea.media),
  files: presentFiles(idea.files),
  messages: messages.map((message) => ({ ...pick(message, MESSAGE_FIELDS), own: message.author?.id === viewer.id })),
  ...(!isGuest(viewer) && { contact: contactOf(idea), guestState: guestStateOf(idea) }),
});

module.exports = { presentListItem, presentIdea, reopenedBy, contactOf, guestStateOf };
