"use strict";

const { emitToUser } = require("../../utils/socket");
const { leadersOf } = require("./access");
const { buildIdeaEmail } = require("./email");
const { guestStateOf } = require("./present");

// Profiles from before the setting existed have no value; that counts as on.
const isOn = (user, channel) => user.user_detail?.notifications?.[channel]?.guestIdea !== false;

async function sendEmail(strapi, user, idea, event, message) {
  const { subject, html } = buildIdeaEmail({
    event,
    message,
    language: user.user_detail?.preferences?.language === "en" ? "en" : "de",
    recipientName: user.user_detail?.fullName || user.username,
    ideaId: idea.id,
    title: idea.title,
    guestName: idea.ownerName,
  });
  await strapi.plugins.email.services.email.send({
    to: user.email,
    from: process.env.DEF_FROM,
    replyTo: process.env.DEF_FROM,
    subject,
    html,
  });
}

const sendToast = (user, idea) => emitToUser(user.id, "notification", { type: "guestIdea", ideaId: idea.id });

// Notifying never fails the request that caused it.
const logged = async (strapi, work) => {
  try {
    await work();
  } catch (error) {
    strapi.log.error(error);
  }
};

const notifyMunicipality = (strapi, idea, event, message) =>
  logged(strapi, async () => {
    if (!idea.municipality) return;
    const leaders = await strapi.entityService.findMany("plugin::users-permissions.user", {
      filters: leadersOf(idea.municipality.id),
      fields: ["id", "username", "email"],
      populate: {
        user_detail: {
          fields: ["fullName", "preferences"],
          populate: { notifications: { populate: { app: true, email: true } } },
        },
      },
    });
    await Promise.all(
      leaders.map((leader) =>
        logged(strapi, async () => {
          if (isOn(leader, "app")) sendToast(leader, idea);
          if (isOn(leader, "email")) await sendEmail(strapi, leader, idea, event, message);
        })
      )
    );
  });

// The answer by email is promised to every guest, so no setting turns it off.
const notifyGuest = (strapi, idea, event, message) =>
  logged(strapi, async () => {
    if (guestStateOf(idea) !== "active") return;
    sendToast(idea.owner, idea);
    await sendEmail(strapi, idea.owner, idea, event, message);
  });

module.exports = { notifyMunicipality, notifyGuest };
