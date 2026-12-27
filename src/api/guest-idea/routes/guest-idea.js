"use strict";

module.exports = {
  routes: [
    { method: "GET", path: "/guest-ideas", handler: "guest-idea.find" },
    { method: "GET", path: "/guest-ideas/summary", handler: "guest-idea.summary" },
    { method: "PUT", path: "/guest-ideas/settings", handler: "guest-idea.updateSettings" },
    { method: "GET", path: "/guest-ideas/:id", handler: "guest-idea.findOne" },
    { method: "POST", path: "/guest-ideas", handler: "guest-idea.create" },
    { method: "PUT", path: "/guest-ideas/:id", handler: "guest-idea.update" },
    { method: "POST", path: "/guest-ideas/:id/decision", handler: "guest-idea.decide" },
    { method: "POST", path: "/guest-ideas/:id/messages", handler: "guest-idea.reply" },
    { method: "POST", path: "/guest-ideas/:id/read", handler: "guest-idea.markRead" },
  ],
};
