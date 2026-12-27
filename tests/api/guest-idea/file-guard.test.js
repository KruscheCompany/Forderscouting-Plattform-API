"use strict";

const { guardIdeaFiles } = require("../../../src/api/guest-idea/file-guard");
const { IDEA } = require("./fake-strapi");

const PROJECT = "api::project.project";
const IDEA_FILE = 5;

describe("guardIdeaFiles", () => {
  let write;
  let where;

  beforeEach(() => {
    let subscriber;
    where = jest.fn(({ file_id }) => ({ first: async () => (file_id === IDEA_FILE ? { related_id: 1 } : undefined) }));
    const strapi = {
      getModel: () => ({ attributes: { title: { type: "string" }, media: { type: "media" } } }),
      db: { lifecycles: { subscribe: (fn) => { subscriber = fn; } }, connection: () => ({ where }) },
    };
    guardIdeaFiles(strapi);
    write = (data, { action = "beforeUpdate", uid = PROJECT } = {}) =>
      subscriber({ action, model: { uid }, params: { data } });
  });

  test.each([
    [[IDEA_FILE]], [IDEA_FILE], ["5"], [[{ id: IDEA_FILE }]], [{ connect: [{ id: IDEA_FILE }] }], [{ set: [1, "5"] }],
  ])("refuses the file of an idea on another record: %j", async (media) => {
    await expect(write({ media })).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(write({ media }, { action: "beforeCreate" })).rejects.toMatchObject({ name: "ForbiddenError" });
  });

  // MySQL reads these as 5 as well.
  test.each([[" 5"], ["5 "], ["+5"], ["5.0"], [["5abc"]], [{ id: " 5" }], [{ id: 1, connect: [{ id: IDEA_FILE }] }], [{ id: 1, set: [IDEA_FILE] }]])(
    "refuses ids it cannot check and mixed forms: %j",
    async (media) => {
      await expect(write({ media })).rejects.toMatchObject({ name: "ForbiddenError" });
    }
  );

  test("lets other files, taking files away and ideas themselves pass", async () => {
    await write({ media: [1, 2] });
    await write({ media: null });
    await write({ media: "" });
    await write({ media: [] });
    await write({ media: { disconnect: [{ id: IDEA_FILE }] } });
    await write({ media: [IDEA_FILE] }, { uid: IDEA });
    await write({ media: [IDEA_FILE] }, { action: "afterUpdate" });
  });

  test("asks the database only when files are written", async () => {
    await write({ title: "5" });
    await write(undefined);
    expect(where).not.toHaveBeenCalled();
  });
});
