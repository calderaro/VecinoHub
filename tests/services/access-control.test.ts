import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceContext } from "@/services/types";
import {
  groupMemberships,
  groups,
  neighborhoodMemberships,
  sessions,
  users,
} from "@/db/schema";

vi.mock("@/db", async () => {
  const { testDb } = await import("../helpers/test-database");
  return { db: testDb };
});

import { db } from "@/db";
import { getGroupById, listGroupMembers, updateGroup } from "@/services/groups";
import {
  getNeighborhoodById,
  removeNeighborhoodMember,
  setNeighborhoodMemberRole,
  updateNeighborhoodMember,
  updateNeighborhoodMembershipStatus,
} from "@/services/neighborhoods";
import { updateUserRole, updateUserStatus } from "@/services/users";
import {
  closeTestDatabase,
  ensureTestDatabase,
  resetTestDatabase,
} from "../helpers/test-database";

function createCtx(
  userId: string,
  role: ServiceContext["user"]["role"] = "user"
): ServiceContext {
  return {
    user: {
      id: userId,
      role,
      activeNeighborhoodId: null,
    },
  };
}

async function seedGroupAdminFixtures() {
  const neighborhoodId = randomUUID();
  const userId = randomUUID();
  const groupId = randomUUID();

  await db.insert(users).values({
    id: userId,
    email: "group-admin@example.com",
    name: "Group Admin",
    status: "active",
  });

  await db.insert(neighborhoodMemberships).values({
    id: randomUUID(),
    neighborhoodId,
    userId,
    role: "neighbor",
    status: "active",
  });

  await db.insert(groups).values({
    id: groupId,
    neighborhoodId,
    name: "Managed Group",
  });

  await db.insert(groupMemberships).values({
    id: randomUUID(),
    groupId,
    userId,
    role: "group_admin",
    status: "active",
  });

  return { neighborhoodId, userId, groupId };
}

async function seedPlatformAdmins(statuses: Array<"active" | "inactive">) {
  const adminIds = statuses.map(() => randomUUID());

  await db.insert(users).values(
    adminIds.map((id, index) => ({
      id,
      email: `platform-admin-${index}@example.com`,
      name: `Platform Admin ${index}`,
      role: "platform_admin" as const,
      status: statuses[index],
    }))
  );

  return adminIds;
}

async function seedNeighborhoodAdmins(statuses: Array<"active" | "inactive">) {
  const neighborhoodId = randomUUID();
  const adminIds = statuses.map(() => randomUUID());

  await db.insert(users).values(
    adminIds.map((id, index) => ({
      id,
      email: `neighborhood-admin-${index}@example.com`,
      name: `Neighborhood Admin ${index}`,
      status: "active" as const,
    }))
  );

  await db.insert(neighborhoodMemberships).values(
    adminIds.map((userId, index) => ({
      id: randomUUID(),
      neighborhoodId,
      userId,
      role: "neighborhood_admin" as const,
      status: statuses[index],
    }))
  );

  return { neighborhoodId, adminIds };
}

describe("service access-control regressions", () => {
  beforeAll(async () => {
    await ensureTestDatabase();
  });

  beforeEach(async () => {
    await resetTestDatabase();
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  it("revokes all sessions when a user is deactivated", async () => {
    const userId = randomUUID();
    const token = "session-token";

    await db.insert(users).values({
      id: userId,
      email: "resident@example.com",
      name: "Resident",
      status: "active",
    });
    await db.insert(sessions).values({
      id: randomUUID(),
      token,
      userId,
      expiresAt: new Date("2030-01-01T00:00:00.000Z"),
    });

    await updateUserStatus(createCtx(randomUUID(), "platform_admin"), {
      userId,
      status: "inactive",
    });

    const storedSessions = await db.select().from(sessions);
    const storedUsers = await db.select().from(users);

    expect(storedSessions).toHaveLength(0);
    expect(storedUsers[0]?.status).toBe("inactive");
  });

  it("keeps sessions intact when a user stays active", async () => {
    const userId = randomUUID();

    await db.insert(users).values({
      id: userId,
      email: "resident@example.com",
      name: "Resident",
      status: "active",
    });
    await db.insert(sessions).values({
      id: randomUUID(),
      token: "session-token",
      userId,
      expiresAt: new Date("2030-01-01T00:00:00.000Z"),
    });

    await updateUserStatus(createCtx(randomUUID(), "platform_admin"), {
      userId,
      status: "active",
    });

    const storedSessions = await db.select().from(sessions);

    expect(storedSessions).toHaveLength(1);
    expect(storedSessions[0]?.userId).toBe(userId);
  });

  it("inactivates scoped group memberships and blocks stale group-admin access", async () => {
    const { neighborhoodId, userId, groupId } = await seedGroupAdminFixtures();

    await updateNeighborhoodMembershipStatus(createCtx(randomUUID(), "platform_admin"), {
      neighborhoodId,
      userId,
      status: "inactive",
    });

    const storedMemberships = await db
      .select()
      .from(groupMemberships)
      .where(eq(groupMemberships.userId, userId));

    expect(storedMemberships[0]?.status).toBe("inactive");

    await expect(
      updateGroup(createCtx(userId), { groupId, name: "Blocked Update" })
    ).rejects.toMatchObject({ message: "Neighborhood membership required" });
    await expect(
      getGroupById(createCtx(userId), { groupId })
    ).rejects.toMatchObject({ message: "Neighborhood membership required" });
    await expect(
      listGroupMembers(createCtx(userId), { groupId })
    ).rejects.toMatchObject({ message: "Neighborhood membership required" });
  });

  it("does not restore group access when neighborhood membership is re-added", async () => {
    const { neighborhoodId, userId, groupId } = await seedGroupAdminFixtures();
    const platformCtx = createCtx(randomUUID(), "platform_admin");

    await removeNeighborhoodMember(platformCtx, {
      neighborhoodId,
      userId,
    });

    let storedMemberships = await db
      .select()
      .from(groupMemberships)
      .where(eq(groupMemberships.userId, userId));

    expect(storedMemberships[0]?.status).toBe("inactive");

    await setNeighborhoodMemberRole(platformCtx, {
      neighborhoodId,
      userId,
      role: "neighbor",
    });

    storedMemberships = await db
      .select()
      .from(groupMemberships)
      .where(eq(groupMemberships.userId, userId));

    expect(storedMemberships[0]?.status).toBe("inactive");
    await expect(
      updateGroup(createCtx(userId), { groupId, name: "Still Blocked" })
    ).rejects.toMatchObject({ message: "Neighborhood membership required" });
  });

  it("does not grant resident neighborhood access from a stale standalone neighbor row", async () => {
    const neighborhoodId = randomUUID();
    const userId = randomUUID();

    await db.insert(users).values({
      id: userId,
      email: "resident@example.com",
      name: "Resident",
      status: "active",
    });

    await db.insert(neighborhoodMemberships).values({
      id: randomUUID(),
      neighborhoodId,
      userId,
      role: "neighbor",
      status: "active",
    });

    await db.insert(groups).values({
      id: randomUUID(),
      neighborhoodId,
      name: "Detached Group",
    });

    await expect(
      getNeighborhoodById(createCtx(userId), { neighborhoodId })
    ).rejects.toMatchObject({ message: "Neighborhood membership required" });
  });

  it("blocks demoting or deactivating the last active platform admin", async () => {
    const [adminId, inactiveAdminId] = await seedPlatformAdmins(["active", "inactive"]);
    const ctx = createCtx(adminId, "platform_admin");

    await expect(
      updateUserRole(ctx, { userId: adminId, role: "user" })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Assign another platform admin before removing the last one",
    });
    await expect(
      updateUserStatus(ctx, { userId: adminId, status: "inactive" })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Assign another platform admin before removing the last one",
    });

    const [stored] = await db.select().from(users).where(eq(users.id, adminId));
    expect(stored?.role).toBe("platform_admin");
    expect(stored?.status).toBe("active");

    // Changes to admins that are already inactive are not blocked.
    await expect(
      updateUserRole(ctx, { userId: inactiveAdminId, role: "user" })
    ).resolves.toMatchObject({ role: "user" });
  });

  it("allows demoting a platform admin while another active admin remains", async () => {
    const [firstAdminId, secondAdminId] = await seedPlatformAdmins(["active", "active"]);
    const ctx = createCtx(firstAdminId, "platform_admin");

    await expect(
      updateUserRole(ctx, { userId: secondAdminId, role: "user" })
    ).resolves.toMatchObject({ role: "user" });
    await expect(
      updateUserStatus(ctx, { userId: firstAdminId, status: "inactive" })
    ).rejects.toMatchObject({
      message: "Assign another platform admin before removing the last one",
    });
  });

  it("blocks removing the last active neighborhood admin through any membership mutation", async () => {
    const {
      neighborhoodId,
      adminIds: [adminId],
    } = await seedNeighborhoodAdmins(["active", "inactive"]);
    const ctx = createCtx(randomUUID(), "platform_admin");
    const expectedError = {
      code: "FORBIDDEN",
      message: "Assign another neighborhood admin before removing the last one",
    };

    await expect(
      setNeighborhoodMemberRole(ctx, { neighborhoodId, userId: adminId, role: "neighbor" })
    ).rejects.toMatchObject(expectedError);
    await expect(
      updateNeighborhoodMembershipStatus(ctx, {
        neighborhoodId,
        userId: adminId,
        status: "inactive",
      })
    ).rejects.toMatchObject(expectedError);
    await expect(
      updateNeighborhoodMember(ctx, { neighborhoodId, userId: adminId, role: "neighbor" })
    ).rejects.toMatchObject(expectedError);
    await expect(
      updateNeighborhoodMember(ctx, { neighborhoodId, userId: adminId, status: "inactive" })
    ).rejects.toMatchObject(expectedError);
    await expect(
      removeNeighborhoodMember(ctx, { neighborhoodId, userId: adminId })
    ).rejects.toMatchObject(expectedError);

    const [stored] = await db
      .select()
      .from(neighborhoodMemberships)
      .where(eq(neighborhoodMemberships.userId, adminId));
    expect(stored?.role).toBe("neighborhood_admin");
    expect(stored?.status).toBe("active");

    // Re-confirming the admin role is still allowed.
    await expect(
      setNeighborhoodMemberRole(ctx, {
        neighborhoodId,
        userId: adminId,
        role: "neighborhood_admin",
      })
    ).resolves.toMatchObject({ role: "neighborhood_admin", status: "active" });
  });

  it("allows removing a neighborhood admin while another active admin remains", async () => {
    const {
      neighborhoodId,
      adminIds: [firstAdminId, secondAdminId],
    } = await seedNeighborhoodAdmins(["active", "active"]);
    const ctx = createCtx(firstAdminId);

    await expect(
      removeNeighborhoodMember(ctx, { neighborhoodId, userId: secondAdminId })
    ).resolves.toMatchObject({ userId: secondAdminId });
    await expect(
      updateNeighborhoodMember(ctx, { neighborhoodId, userId: firstAdminId, role: "neighbor" })
    ).rejects.toMatchObject({
      message: "Assign another neighborhood admin before removing the last one",
    });
  });
});
