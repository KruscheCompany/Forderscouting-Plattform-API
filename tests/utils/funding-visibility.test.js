"use strict";

const { fundingVisibleClause } = require("../../src/utils/funding-visibility");

describe("fundingVisibleClause", () => {
  test("admins are not restricted", () => {
    expect(fundingVisibleClause({ id: 1, role: { type: "admin" } })).toBeNull();
  });

  test("others see what they own, edit or read, or what is listed, and only published unless it is their own", () => {
    expect(fundingVisibleClause({ id: 7, role: { type: "authenticated" } })).toEqual({
      $and: [
        {
          $or: [
            { owner: { id: 7 } },
            { editors: { id: 7 } },
            { readers: { id: 7 } },
            { visibility: { $in: ["listed only", "all users"] } },
          ],
        },
        { $or: [{ published: true }, { owner: { id: 7 } }] },
      ],
    });
  });
});
