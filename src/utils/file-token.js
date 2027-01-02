"use strict";

// The PDF viewer runs on another host and can only be given an address, and
// addresses end up in web server logs. So the address carries a token that
// opens one file for a few minutes. It has no `id`, which is what would make
// Strapi accept it as a login.
const LIFETIME = "5m";

const jwtService = (strapi) => strapi.service("plugin::users-permissions.jwt");

const issueFileToken = (strapi, fileId, userId) =>
  jwtService(strapi).issue({ file: fileId, reader: userId }, { expiresIn: LIFETIME });

/** The id of the user who asks for the file, or null without a valid token. */
async function readerOfFile(strapi, ctx) {
  const { token } = ctx.request.query;
  try {
    if (token) {
      const { file, reader } = await jwtService(strapi).verify(token);
      return file === Number(ctx.params.id) ? reader : null;
    }
    const { id } = await jwtService(strapi).verify(ctx.request.header.authorization?.split(" ")[1]);
    return id ?? null;
  } catch (error) {
    return null;
  }
}

module.exports = { issueFileToken, readerOfFile };
