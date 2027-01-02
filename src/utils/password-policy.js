"use strict";

// The same rules as on the FE's reset page (src/pages/ResetPassword.vue).
const RULES = [/^.{8,}$/s, /[A-Z]/, /[0-9]/, /[!@#$%^&*()\-_+=]/];

const meetsPasswordRules = (password) => RULES.every((rule) => rule.test(password));

module.exports = { meetsPasswordRules };
