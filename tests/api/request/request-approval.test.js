"use strict";

const mockFindMany = jest.fn();
const mockEntityUpdate = jest.fn();
const mockRaw = jest.fn();
const mockSuperUpdate = jest.fn();
const mockSuperDelete = jest.fn();
const mockEmailSend = jest.fn();
const mockResolveUserScope = jest.fn();
const mockLogError = jest.fn();
const mockDuplicateFromRequest = jest.fn();

jest.mock("../../../src/utils/scope-resolver", () => ({
  ...jest.requireActual("../../../src/utils/scope-resolver"),
  resolveUserScope: (...args) => mockResolveUserScope(...args),
}));

const mockStrapi = {
  entityService: { findMany: mockFindMany, update: mockEntityUpdate },
  db: { connection: { context: { raw: mockRaw } } },
  plugins: { email: { services: { email: { send: mockEmailSend } } } },
  log: { error: mockLogError },
  controller: () => ({ duplicateProjectFromRequest: mockDuplicateFromRequest }),
};

jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) => {
      const base = { update: mockSuperUpdate, delete: mockSuperDelete };
      const own = cfgFn({ strapi: mockStrapi });
      return Object.setPrototypeOf(own, base);
    },
  },
}));

const requestController = require("../../../src/api/request/controllers/request.js");

const NOT_ALLOWED_DE = "Sie sind nicht berechtigt, diese Anfrage anzunehmen.";
const APPROVER = 7;
const REQUESTER = 42;

function makeCtx({ role = "authenticated", approved = true } = {}) {
  return {
    state: { user: { id: APPROVER, role: { type: role } } },
    params: { id: 5 },
    request: { body: { data: { approved } }, headers: { "accept-language": "de" } },
    forbidden: jest.fn((msg) => ({ forbidden: msg })),
    badRequest: jest.fn((msg) => ({ badRequest: msg })),
  };
}

const requestRow = ({ type = "edit", funding = null, project = null, roleType = "authenticated" } = {}) => ({
  id: 5,
  type,
  approved: false,
  user: {
    id: REQUESTER,
    username: "req",
    email: "req@example.com",
    user_detail: { municipality: null, landkreis: null, assignedLocation: null },
    role: { type: roleType },
  },
  funding,
  project,
});

const ownedProject = { id: 3, title: "P", owner: { id: APPROVER } };
const ownedFunding = { id: 9, title: "F", owner: { id: APPROVER } };

beforeEach(() => {
  jest.clearAllMocks();
  mockSuperDelete.mockResolvedValue({ data: { id: 5 } });
  mockSuperUpdate.mockResolvedValue({ data: { id: 5 } });
  mockEntityUpdate.mockResolvedValue({});
  mockEmailSend.mockResolvedValue();
  process.env.DEF_FROM = "noreply@example.com";
});

describe("request approval grants access through the relation, not raw SQL", () => {
  test.each([
    ["edit", "project", "api::project.project", 3, "editors"],
    ["view", "project", "api::project.project", 3, "readers"],
    ["edit", "funding", "api::funding.funding", 9, "editors"],
    ["view", "funding", "api::funding.funding", 9, "readers"],
  ])("an approved %s request on a %s connects the requester as %s", async (type, kind, uid, id, field) => {
    const target = kind === "project" ? { project: ownedProject } : { funding: ownedFunding };
    mockFindMany.mockResolvedValueOnce([requestRow({ type, ...target })]).mockResolvedValue([]);

    await requestController.update(makeCtx());

    expect(mockRaw).not.toHaveBeenCalled();
    expect(mockEntityUpdate).toHaveBeenCalledWith(uid, id, {
      data: { [field]: { connect: [REQUESTER] } },
    });
    expect(mockSuperDelete).toHaveBeenCalled();
  });

  test("the request is kept when granting fails, and the error reaches the caller", async () => {
    mockFindMany.mockResolvedValueOnce([requestRow({ project: ownedProject })]).mockResolvedValue([]);
    mockEntityUpdate.mockRejectedValue(new Error("db down"));

    await expect(requestController.update(makeCtx())).rejects.toThrow("db down");

    expect(mockSuperDelete).not.toHaveBeenCalled();
  });

  test("a failing notification email does not undo the approval", async () => {
    mockFindMany
      .mockResolvedValueOnce([requestRow({ project: ownedProject, roleType: "guest" })])
      .mockResolvedValue([]);
    mockEmailSend.mockRejectedValue(new Error("smtp down"));

    await requestController.update(makeCtx());

    expect(mockEntityUpdate).toHaveBeenCalled();
    expect(mockSuperDelete).toHaveBeenCalled();
    expect(mockLogError).toHaveBeenCalled();
    const logged = JSON.stringify(mockLogError.mock.calls);
    expect(logged).not.toContain("req@example.com");
    expect(logged).toContain("request 5");
  });

  test("a rejected request grants nothing and is deleted", async () => {
    mockFindMany.mockResolvedValueOnce([requestRow({ project: ownedProject })]).mockResolvedValue([]);

    await requestController.update(makeCtx({ approved: false }));

    expect(mockEntityUpdate).not.toHaveBeenCalled();
    expect(mockSuperDelete).toHaveBeenCalled();
  });
});

describe("municipal leader: guest pre-approval only for guests in their municipality", () => {
  const LEADER_SCOPE = { locationIds: [100, 101] };

  test("pre-approves a pending guest request in their scope", async () => {
    mockResolveUserScope.mockResolvedValue(LEADER_SCOPE);
    mockFindMany.mockResolvedValueOnce([{ id: 5 }]);
    const ctx = makeCtx({ role: "leader" });

    await requestController.update(ctx);

    const [uid, query] = mockFindMany.mock.calls[0];
    expect(uid).toBe("api::request.request");
    expect(query.filters).toEqual({
      id: 5,
      guest: true,
      leaderApproved: false,
      user: { user_detail: { assignedLocation: { id: { $in: [100, 101] } } } },
    });
    expect(ctx.request.body.data).toEqual({ approved: false, leaderApproved: true });
    expect(mockSuperUpdate).toHaveBeenCalledWith(ctx);
    expect(mockEntityUpdate).not.toHaveBeenCalled();
  });

  test("rejecting a pending guest request in their scope deletes it", async () => {
    mockResolveUserScope.mockResolvedValue(LEADER_SCOPE);
    mockFindMany.mockResolvedValueOnce([{ id: 5 }]);

    await requestController.update(makeCtx({ role: "leader", approved: false }));

    expect(mockSuperDelete).toHaveBeenCalled();
    expect(mockSuperUpdate).not.toHaveBeenCalled();
  });

  test("cannot pre-approve or reject a request outside their scope that they do not own", async () => {
    mockResolveUserScope.mockResolvedValue(LEADER_SCOPE);
    mockFindMany.mockResolvedValue([]);
    const ctx = makeCtx({ role: "leader" });

    await requestController.update(ctx);

    expect(ctx.forbidden).toHaveBeenCalledWith(NOT_ALLOWED_DE);
    expect(mockSuperUpdate).not.toHaveBeenCalled();
    expect(mockSuperDelete).not.toHaveBeenCalled();
  });

  test("a leader without a scope has no guest requests to pre-approve", async () => {
    mockResolveUserScope.mockResolvedValue(null);
    mockFindMany.mockResolvedValue([]);
    const ctx = makeCtx({ role: "leader" });

    await requestController.update(ctx);

    expect(mockFindMany.mock.calls[0][1].filters).toMatchObject({ $or: expect.any(Array) });
    expect(ctx.forbidden).toHaveBeenCalledWith(NOT_ALLOWED_DE);
    expect(mockSuperUpdate).not.toHaveBeenCalled();
  });

  test("a leader who owns the project approves a non-guest request as owner", async () => {
    mockResolveUserScope.mockResolvedValue(LEADER_SCOPE);
    mockFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([requestRow({ project: ownedProject })])
      .mockResolvedValue([]);

    await requestController.update(makeCtx({ role: "leader" }));

    expect(mockSuperUpdate).not.toHaveBeenCalled();
    expect(mockEntityUpdate).toHaveBeenCalledWith("api::project.project", 3, {
      data: { editors: { connect: [REQUESTER] } },
    });
    expect(mockSuperDelete).toHaveBeenCalled();
  });
});

describe("owner approval of guest requests waits for the leader", () => {
  test("the owner lookup only matches non-guest or leader-approved requests", async () => {
    mockFindMany.mockResolvedValueOnce([]).mockResolvedValue([]);
    const ctx = makeCtx();

    await requestController.update(ctx);

    const [uid, query] = mockFindMany.mock.calls[0];
    expect(uid).toBe("api::request.request");
    expect(query.filters.$and).toEqual([
      { $or: [{ guest: false }, { guest: { $null: true } }, { leaderApproved: true }] },
    ]);
    expect(ctx.forbidden).toHaveBeenCalledWith(NOT_ALLOWED_DE);
    expect(mockEntityUpdate).not.toHaveBeenCalled();
    expect(mockSuperDelete).not.toHaveBeenCalled();
  });
});

describe("approving a duplicate request", () => {
  test("creates the copy, notifies the guest and deletes the request", async () => {
    mockFindMany
      .mockResolvedValueOnce([requestRow({ type: "duplicate", project: ownedProject, roleType: "guest" })])
      .mockResolvedValue([]);
    mockDuplicateFromRequest.mockResolvedValue({ id: 99 });
    const ctx = makeCtx();

    await requestController.update(ctx);

    expect(mockDuplicateFromRequest).toHaveBeenCalledWith(ctx, expect.objectContaining({ id: 5, type: "duplicate" }));
    expect(mockEmailSend).toHaveBeenCalled();
    expect(mockSuperDelete).toHaveBeenCalled();
  });

  test("a failed copy keeps the request, sends no mail and reaches the caller", async () => {
    mockFindMany
      .mockResolvedValueOnce([requestRow({ type: "duplicate", project: ownedProject, roleType: "guest" })])
      .mockResolvedValue([]);
    mockDuplicateFromRequest.mockRejectedValue(new Error("copy failed"));

    await expect(requestController.update(makeCtx())).rejects.toThrow("copy failed");

    expect(mockEmailSend).not.toHaveBeenCalled();
    expect(mockSuperDelete).not.toHaveBeenCalled();
  });
});
