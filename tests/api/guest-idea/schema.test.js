"use strict";

const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../../../src");
const read = (file) => fs.readFileSync(path.join(SRC, file), "utf8");
const schema = (file) => JSON.parse(read(file));

const IDEA = "api/guest-idea/content-types/guest-idea/schema.json";
const MESSAGE = "api/guest-idea-message/content-types/guest-idea-message/schema.json";

// An inverse field would let anyone who may read a municipality, location or
// user pull ideas in through `populate`.
test.each([IDEA, MESSAGE])("no relation in %s has an inverse", (file) => {
  const relations = Object.values(schema(file).attributes).filter((a) => a.type === "relation");
  expect(relations.length).toBeGreaterThan(0);
  relations.forEach((relation) => {
    expect(relation).not.toHaveProperty("inversedBy");
    expect(relation).not.toHaveProperty("mappedBy");
  });
});

test.each([
  "api/municipality/content-types/municipality/schema.json",
  "api/location/content-types/location/schema.json",
  "extensions/users-permissions/content-types/user/schema.json",
])("%s does not link back to ideas", (file) => {
  expect(read(file)).not.toContain("api::guest-idea");
});

test("the feature is off by default, leader notifications are on", () => {
  expect(schema("api/municipality/content-types/municipality/schema.json").attributes.guestIdeasEnabled).toEqual({
    type: "boolean",
    default: false,
  });
  ["app", "email"].forEach((channel) =>
    expect(schema(`components/notifications/${channel}.json`).attributes.guestIdea).toEqual({
      type: "boolean",
      default: true,
    })
  );
});
