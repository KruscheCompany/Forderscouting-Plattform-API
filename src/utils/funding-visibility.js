"use strict";

const { isAdmin } = require("./roles");

/**
 * The fundings `user` may discover, as a funding filter to put into `$and`;
 * the same rule as the funding list (`_buildGetFundingFilters`): their own,
 * edited or read ones, or listed ones, and only published unless their own.
 * Returns null for an admin (no restriction).
 */
function fundingVisibleClause(user) {
  if (isAdmin(user)) return null;
  const mine = () => ({ owner: { id: user.id } });
  return {
    $and: [
      {
        $or: [
          mine(),
          { editors: { id: user.id } },
          { readers: { id: user.id } },
          { visibility: { $in: ["listed only", "all users"] } },
        ],
      },
      { $or: [{ published: true }, mine()] },
    ],
  };
}

module.exports = { fundingVisibleClause };
