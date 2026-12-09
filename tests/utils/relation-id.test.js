"use strict";

const { parseRelationId } = require("../../src/utils/relation-id");

describe("parseRelationId", () => {
  test.each([undefined, null])("%p is absent", (value) => {
    expect(parseRelationId(value)).toEqual({ present: false, id: null });
  });

  test.each([
    [5, 5],
    ["5", 5],
    [{ id: 5 }, 5],
    [{ id: "5" }, 5],
  ])("%p is the id %p", (value, id) => {
    expect(parseRelationId(value)).toEqual({ present: true, id });
  });

  test.each([
    [{ connect: [5] }],
    [{ set: [5] }],
    [{ connect: [{ id: 5 }] }],
    [[5]],
    [[{ id: 5 }]],
    [{ id: 5, connect: [6] }],
    [{ id: 5, disconnect: [5] }],
    [{}],
    [{ id: null }],
    [{ id: { id: 5 } }],
    ["5a"],
    [""],
    [" 5"],
    [0],
    [-1],
    [1.5],
    [NaN],
    [true],
  ])("%p is present but invalid", (value) => {
    expect(parseRelationId(value)).toEqual({ present: true, id: null });
  });
});
