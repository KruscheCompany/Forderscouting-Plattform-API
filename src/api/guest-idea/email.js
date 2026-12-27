"use strict";

const { translate } = require("../../utils/i18n");
const { buildEmailHtml, escapeHtml } = require("../../utils/email-template");

const TEXT_KEYS = {
  created: "Created",
  edited: "Edited",
  guestReply: "GuestReply",
  leaderReply: "LeaderReply",
  accepted: "Accepted",
  rejected: "Rejected",
  meeting: "Meeting",
};

// The API has no setting of its own for the frontend's address.
function ideaLink(id) {
  try {
    const { protocol, origin } = new URL(process.env.VORPRUEFUNG_REVIEW_PAGE);
    if (/^https?:$/.test(protocol)) return `${origin}/ideas/${id}`;
  } catch (error) {
    // logged below
  }
  strapi.log.error("VORPRUEFUNG_REVIEW_PAGE is missing or invalid: emails about guest ideas have no link");
  return null;
}

const formatDate = (language, date) =>
  new Intl.DateTimeFormat(language === "en" ? "en-GB" : "de-DE", {
    timeZone: "Europe/Berlin",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(date));

const listHtml = (title, items) =>
  items.length ? `<p>${title}</p><ul>${items.map((item) => `<li>${item}</li>`).join("")}</ul>` : "";

function meetingHtml(text, language, message) {
  const contact = [message.wantsPhoneCall && text("Phone"), message.wantsOnsiteMeeting && text("Onsite")].filter(Boolean);
  const dates = (message.suggestedDates || []).map((date) => formatDate(language, date));
  return `${listHtml(text("Contact"), contact)}${listHtml(text("Dates"), dates)}<p>${text("MeetingHint")}</p>`;
}

function buildIdeaEmail({ event, language, recipientName, ideaId, title, guestName, message }) {
  const text = (key, params) => translate(language, `guestIdeaMail${key}`, params);
  const kind = TEXT_KEYS[event === "decision" ? message.decision : event];
  const link = ideaLink(ideaId);

  const intro = `<p style="margin-top: 0;">${text(`${kind}Body`, { title: escapeHtml(title), guest: escapeHtml(guestName) })}</p>`;
  const quote = message?.text
    ? `<p style="border-left: 3px solid #000055; padding-left: 12px;">${escapeHtml(message.text).replace(/\r?\n/g, "<br />")}</p>`
    : "";
  const meeting = message?.decision === "meeting" ? meetingHtml(text, language, message) : "";

  return {
    subject: text(`${kind}Subject`, { title: title.replace(/\s+/g, " ") }),
    html: buildEmailHtml({
      greeting: recipientName ? text("Greeting", { name: escapeHtml(recipientName) }) : undefined,
      bodyHtml: `${intro}${quote}${meeting}`,
      cta: link ? { label: text("Button"), url: link } : null,
      language,
    }),
  };
}

module.exports = { ideaLink, buildIdeaEmail };
